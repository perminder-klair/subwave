// Runs the CLI itself against a fake `docker`, a scratch HOME and a scratch
// install, so it never talks to a daemon or a real station. SUBWAVE_TEST_BIN
// runs the same checks on a compiled binary, whose child_process is Bun's.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

import { restartAction } from '../src/restart-policy.ts';
import { readTail } from '../src/doctor.ts';
import { parseEnvFile } from '../src/util.ts';
import { movePinInEnv, pinAhead } from '../src/version.ts';
import { CLI_VERSION } from '../src/assets.ts';

const root = mkdtempSync(join(tmpdir(), 'subwave-cli-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >>"$FAKE_LOG"
case "$FAKE_DOCKER" in
  down) echo "Cannot connect to the Docker daemon" >&2; exit 1 ;;
  denied) echo "permission denied while trying to connect to unix:///var/run/docker.sock" >&2; exit 1 ;;
esac
case " $* " in
  *config_files*) echo "$SUBWAVE_HOME/\${FAKE_FILE:-docker-compose.yml}" ;;
  *" ps -q "*) [ "$FAKE_STACK" = down ] || echo abc ;;
  *" ps --format json "*) echo '{"Service":"controller","State":"running"}' ;;
  *" config --services "*) echo controller; case "$*" in *overlay.yml*) echo extra ;; esac ;;
  *" up "*) exit "\${FAKE_UP_EXIT:-0}" ;;
  *" restart "*) exit "\${FAKE_RESTART_EXIT:-0}" ;;
  *" inspect "*) exit 1 ;;
esac
exit 0
`;

const onPath = (bin: string): string | undefined =>
  (process.env.PATH ?? '').split(delimiter).map((d) => join(d, bin)).find((f) => existsSync(f));

// PATH holds only what is linked here, so "docker isn't installed" is real.
function binDir(name: string, docker: boolean): string {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const b of ['bash', 'sh', 'env', 'which', 'curl', 'cat']) {
    const at = onPath(b);
    if (at) symlinkSync(at, join(dir, b));
  }
  if (docker) {
    writeFileSync(join(dir, 'docker'), FAKE_DOCKER);
    chmodSync(join(dir, 'docker'), 0o755);
  }
  return dir;
}
const withDocker = binDir('bin', true);
const withoutDocker = binDir('bin-nodocker', false);

const testBin = process.env.SUBWAVE_TEST_BIN ? resolve(process.env.SUBWAVE_TEST_BIN) : null;
const cliDir = resolve(import.meta.dirname, '..');
const command = testBin ? [testBin] : [process.execPath, '--import', import.meta.resolve('tsx'), join(cliDir, 'src', 'cli.ts')];

let n = 0;
interface Run { code: number | null; out: string; docker: string[]; home: string; ms: number }

function run(args: string[], opts: {
  env?: Record<string, string>; dotenv?: string; clone?: boolean; path?: string; files?: string[];
} = {}): Promise<Run> {
  const dir = join(root, `run-${n++}`);
  const home = join(dir, 'install');
  const log = join(dir, 'docker.log');
  mkdirSync(home, { recursive: true });
  for (const f of opts.files ?? ['docker-compose.yml']) writeFileSync(join(home, f), 'services: {}\n');
  writeFileSync(join(home, '.env'), `ADMIN_USER=admin\nADMIN_PASS=x\n${opts.dotenv ?? ''}`);
  writeFileSync(log, '');
  if (opts.clone) {
    for (const d of ['controller', 'web']) {
      mkdirSync(join(home, d));
      writeFileSync(join(home, d, 'package.json'), '{}');
    }
  }
  const t0 = performance.now();
  return new Promise((done) => {
    const child = spawn(command[0] as string, [...command.slice(1), ...args], {
      cwd: dir,
      env: {
        HOME: dir, XDG_CONFIG_HOME: join(dir, '.config'), SUBWAVE_HOME: home, NO_COLOR: '1',
        PATH: opts.path ?? withDocker, FAKE_LOG: log, FAKE_DOCKER: 'ok',
        // Never the real installer, whatever the binary under test does.
        SUBWAVE_INSTALLER_URL: 'http://127.0.0.1:1/', ...opts.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('close', (code) => done({
      code, out, home, ms: performance.now() - t0,
      docker: readFileSync(log, 'utf8').split('\n').filter(Boolean),
    }));
  });
}
const changed = (r: Run) => r.docker.filter((l) => / (up|pull|down|restart|build) ?/.test(l));

describe('commands', { concurrency: 6 }, () => {
  for (const args of [['update'], ['self-update'], ['uninstall', '--yes'], ['stop'], ['start'], ['restart', 'web']]) {
    it(`${args.join(' ')} --help prints help and runs nothing`, async () => {
      const r = await run([...args, '--help']);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /^SUB\/WAVE — operator CLI/);
      assert.deepEqual(r.docker, []);
    });
  }

  it('restart: a flag may come before the service', async () => {
    const r = await run(['restart', '--build', 'controller'], { clone: true });
    assert.deepEqual(changed(r), ['compose -f docker-compose.yml up -d --force-recreate --build --no-deps controller']);
  });

  it('restart all recreates the stack', async () => {
    const r = await run(['restart', 'all']);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(changed(r), ['compose -f docker-compose.yml up -d --force-recreate']);
  });

  it('restart in prod: a clone rebuilds, a standalone install recreates', async () => {
    const [clone, standalone] = await Promise.all([run(['restart', 'broadcast'], { clone: true }), run(['restart', 'web'])]);
    assert.deepEqual(changed(clone), ['compose -f docker-compose.yml up -d --force-recreate --build --no-deps broadcast']);
    assert.deepEqual(changed(standalone), ['compose -f docker-compose.yml up -d --force-recreate --no-deps web']);
  });

  it('a docker failure is the exit code of start and restart', async () => {
    const [start, one, all] = await Promise.all([
      run(['start', 'prod'], { env: { FAKE_STACK: 'down', FAKE_UP_EXIT: '1' } }),
      run(['restart', 'web'], { env: { FAKE_UP_EXIT: '1' } }),
      run(['restart', 'all'], { env: { FAKE_UP_EXIT: '1' } }),
    ]);
    for (const r of [start, one, all]) {
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /docker compose exited 1/);
    }
  });

  it('no docker: every command says so in words and fails', async () => {
    const runs = await Promise.all(['start', 'stop', 'restart', 'logs', 'update', 'setup'].map((c) => run([c], { path: withoutDocker })));
    for (const r of runs) {
      assert.notEqual(r.code, 0, r.out);
      assert.match(r.out, /docker is not installed/);
      assert.doesNotMatch(r.out, /ENOENT|\n\s+at /);
    }
  });

  it('status tells a stopped stack from a docker it cannot reach', async () => {
    const [stopped, down, denied] = await Promise.all([
      run(['status'], { env: { FAKE_STACK: 'down' } }),
      run(['status'], { env: { FAKE_DOCKER: 'down' } }),
      run(['status'], { env: { FAKE_DOCKER: 'denied' } }),
    ]);
    assert.match(stopped.out, /stack down/);
    assert.match(down.out, /daemon is not answering/);
    assert.match(denied.out, /docker group/);
    for (const r of [down, denied]) assert.doesNotMatch(r.out, /stack down/);
  });

  it('status --json keeps its docker values', async () => {
    const [missing, denied] = await Promise.all([
      run(['status', '--json'], { path: withoutDocker }),
      run(['status', '--json'], { env: { FAKE_DOCKER: 'denied' } }),
    ]);
    assert.equal(JSON.parse(missing.out).docker, 'unavailable');
    assert.equal(JSON.parse(denied.out).docker, 'permission-denied');
  });

  it('listen without a browser opener prints the address', async () => {
    const r = await run(['listen', 'prod']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /could not launch a browser/);
  });

  it('logs knows a service only a COMPOSE_FILE overlay adds, and fails on an unknown one', async () => {
    const [known, unknown] = await Promise.all([
      run(['logs', 'extra'], { dotenv: 'COMPOSE_FILE=docker-compose.yml:overlay.yml\n' }),
      run(['logs', 'nope']),
    ]);
    assert.equal(known.code, 0, known.out);
    assert.ok(known.docker.some((l) => l.endsWith('logs -f --tail=200 extra')), known.out);
    assert.equal(unknown.code, 1, unknown.out);
  });

  it('update leaves a pin newer than the CLI alone, and moves an older one', async () => {
    const [ahead, behind] = await Promise.all([
      run(['update'], { dotenv: 'SUBWAVE_VERSION=999.0.0\n' }),
      run(['update'], { dotenv: 'SUBWAVE_VERSION=0.1.0\n' }),
    ]);
    const pin = (r: Run) => parseEnvFile(join(r.home, '.env')).SUBWAVE_VERSION;
    assert.equal(pin(ahead), '999.0.0');
    assert.match(ahead.out, /newer than this CLI/);
    assert.equal(pin(behind), CLI_VERSION);
  });

  it('self-update fails when the installer cannot be fetched or fails', { skip: !testBin && 'needs a compiled binary' }, async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/bad') res.end('exit 3\n');
      else if (req.url === '/good') res.end('echo "args: $*"\n');
      else { res.statusCode = 502; res.end('exit 0\n'); }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const at = (path: string) => ({ env: { SUBWAVE_INSTALLER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}` } });
    const [gone, bad, good] = await Promise.all(['/502', '/bad', '/good'].map((u) => run(['self-update'], at(u))));
    server.close();
    for (const r of [gone, bad]) {
      assert.equal(r!.code, 1, r!.out);
      assert.doesNotMatch(r!.out, /self-update complete/);
    }
    assert.equal(good!.code, 0, good!.out);
    assert.match(good!.out, /args: --dir /);
    assert.match(good!.out, /self-update complete/);
  });

  it('status and doctor ask the controller for everything at once', async () => {
    let open = 0;
    let most = 0;
    const server = http.createServer((_req, res) => {
      most = Math.max(most, ++open);
      setTimeout(() => {
        open--;
        res.setHeader('content-type', 'application/json');
        res.end('{"status":"on-air","needsSetup":false,"streamOnline":true}');
      }, 600);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const dotenv = `CADDY_PORT=${(server.address() as AddressInfo).port}\n`;
    const status = await run(['status'], { dotenv });
    assert.match(status.out, /stream: online/);
    assert.equal(most, 2);
    most = 0;
    const doctor = await run(['doctor'], { dotenv });
    assert.match(doctor.out, /on-air/);
    assert.equal(most, 4);
    server.close();
  });
});

it('restart policy', () => {
  const at = (env: 'dev' | 'prod' | 'prod-byo', clone: boolean, service: string, forceBuild = false) =>
    restartAction({ env, clone, service, forceBuild });
  for (const env of ['prod', 'prod-byo'] as const) {
    for (const s of ['controller', 'broadcast', 'web', 'router', 'caddy']) {
      assert.equal(at(env, true, s), 'build', s);
      assert.equal(at(env, false, s), 'recreate', s);
    }
    assert.equal(at(env, true, 'analyzer'), 'recreate');
    assert.equal(at(env, true, 'analyzer', true), 'build');
  }
  assert.equal(at('dev', true, 'controller'), 'recreate');
  assert.equal(at('dev', true, 'broadcast'), 'restart');
  assert.equal(at('dev', true, 'broadcast', true), 'build');
});

it('the version pin never moves back', () => {
  const move = (from: string, to: string) => movePinInEnv(`SUBWAVE_VERSION=${from}\n`, to)?.text.trim() ?? null;
  assert.equal(move('1.40.0', '1.38.0'), null);
  assert.equal(move('1.40', '1.38.0'), null);
  assert.equal(move('v1.39.0', '1.38.0'), null);
  assert.equal(move('1.38.0', '1.38.0-rc.1'), null);
  assert.equal(move('1.9.0', '1.38.0'), 'SUBWAVE_VERSION=1.38.0');
  assert.equal(move('1.38.0-rc.1', '1.38.0'), 'SUBWAVE_VERSION=1.38.0');
  assert.equal(pinAhead('SUBWAVE_VERSION=1.40.0 # held\n', '1.38.0'), '1.40.0');
  assert.equal(pinAhead('SUBWAVE_VERSION=latest\n', '1.38.0'), null);
  assert.equal(pinAhead('', '1.38.0'), null);
});

it('a .env login reads as compose reads it', () => {
  const file = join(root, 'login.env');
  for (const text of [
    'ADMIN_USER=admin\nADMIN_PASS=secret # mine\n',
    "ADMIN_USER=admin\nADMIN_PASS='secret' # mine\n",
    'ADMIN_USER=admin\r\nADMIN_PASS=secret\r\n',
    'export ADMIN_USER=admin\nexport ADMIN_PASS="secret"\n',
  ]) {
    writeFileSync(file, text);
    assert.deepEqual(parseEnvFile(file), { ADMIN_USER: 'admin', ADMIN_PASS: 'secret' }, JSON.stringify(text));
  }
});

it('readTail reads the end of a file, or all of a short one', () => {
  const file = join(root, 'tail.log');
  writeFileSync(file, 'abcdef');
  assert.equal(readTail(file, 3), 'def');
  assert.equal(readTail(file, 100), 'abcdef');
});
