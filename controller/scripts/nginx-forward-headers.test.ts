// Every nginx snippet the project hands out must forward the request's identity
// to whatever it proxies: Host, X-Real-IP, X-Forwarded-Proto, and X-Forwarded-For
// written over, never appended to (#2928). nginx inherits `proxy_set_header`
// from the level above only into a level that sets none of its own, so a
// location that adds one header (the live mic's Upgrade, a Cookie strip) loses
// every forwarding header the server level set. Where nginx sets no
// X-Forwarded-For it passes the client's own through untouched, and
// middleware/ratelimit.ts `clientIp()` keys every per-IP gate (request cooldown
// and caps, the station-password throttle, likes, the admin lockout) on its
// left-most entry, as Icecast does for a trusted proxy. So a lost header is not
// only every listener sharing nginx's address: any client can name its own.
//
// The model below is nginx's own rule, checked on nginx 1.27 with the recipes in
// front of a header-echo upstream: a level's effective headers are its own
// `proxy_set_header` lines if it has any, else its parent's effective ones. The
// top of a snippet is the server block it is pasted into, which sets nothing of
// these (Nginx Proxy Manager's Advanced tab included: NPM sets them inside its
// own `location /`, which an Advanced location does not inherit).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

const FORWARDED: Record<string, string> = {
  host: '$host',
  'x-real-ip': '$remote_addr',
  // Written over: `$proxy_add_x_forwarded_for` keeps the client's own chain in front.
  'x-forwarded-for': '$remote_addr',
  'x-forwarded-proto': '$scheme',
};

type Directive = { name: string; args: string[]; block?: Directive[] };
type Snippet = { where: string; text: string };

function tokens(text: string): string[] {
  const out: string[] = [];
  let word = '';
  const flush = () => {
    if (word) out.push(word);
    word = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '#') {
      flush();
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '"' || c === "'") {
      flush();
      const end = text.indexOf(c, i + 1);
      assert.notEqual(end, -1, `unclosed quote in: ${text.slice(i, i + 40)}`);
      out.push(text.slice(i + 1, end));
      i = end;
    } else if (c === '{' || c === '}' || c === ';') {
      flush();
      out.push(c);
    } else if (/\s/.test(c)) {
      flush();
    } else {
      word += c;
    }
  }
  flush();
  return out;
}

function parse(text: string): Directive[] {
  const list = tokens(text);
  let at = 0;
  const level = (): Directive[] => {
    const out: Directive[] = [];
    while (at < list.length && list[at] !== '}') {
      const words: string[] = [];
      while (at < list.length && !['{', '}', ';'].includes(list[at])) words.push(list[at++]);
      assert.ok(words.length > 0, `stray "${list[at]}"`);
      const [name, ...args] = words;
      if (list[at] === '{') {
        at += 1;
        out.push({ name, args, block: level() });
        assert.equal(list[at], '}', `${name} ${args.join(' ')} never closes`);
        at += 1;
      } else {
        assert.equal(list[at], ';', `${name} ${args.join(' ')} has no ";"`);
        at += 1;
        out.push({ name, args });
      }
    }
    return out;
  };
  const top = level();
  assert.equal(at, list.length, 'an unmatched "}"');
  return top;
}

// Every nginx code block in the docs and the web setup pages.
function snippets(): Snippet[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(root + dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(md|mdx|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  for (const dir of ['docs', 'web/app', 'web/components']) walk(dir);
  for (const entry of readdirSync(root)) if (entry.endsWith('.md')) files.push(entry);
  const out: Snippet[] = [];
  for (const file of files) {
    const text = readFileSync(root + file, 'utf8');
    const blocks = file.endsWith('.tsx')
      ? text.matchAll(/<CodeBlock\s+lang="nginx">\{`([\s\S]*?)`\}<\/CodeBlock>/g)
      : text.matchAll(/```nginx\n([\s\S]*?)```/g);
    for (const m of blocks) {
      const line = text.slice(0, m.index).split('\n').length;
      out.push({ where: `${file}:${line}`, text: m[1] });
    }
  }
  return out;
}

const label = (d: Directive) => [d.name, ...d.args].join(' ');
const headersOf = (level: Directive[]) =>
  level.filter((d) => d.name === 'proxy_set_header').map((d) => [d.args[0].toLowerCase(), d.args[1]] as const);

// Walk every level, carrying the headers it inherits.
function visit(
  level: Directive[],
  path: string[],
  inherited: ReadonlyArray<readonly [string, string]>,
  each: (level: Directive[], path: string[], effective: ReadonlyArray<readonly [string, string]>, own: boolean) => void,
) {
  const own = headersOf(level);
  const effective = own.length ? own : inherited;
  each(level, path, effective, own.length > 0);
  for (const d of level) if (d.block) visit(d.block, [...path, label(d)], effective, each);
}

function missing(effective: ReadonlyArray<readonly [string, string]>): string[] {
  return Object.entries(FORWARDED)
    .filter(([name, value]) => !effective.some(([n, v]) => n === name && v === value))
    .map(([name, value]) => `${name} ${value}`);
}

test('the scan finds the nginx snippets it is meant to check', () => {
  const where = snippets().map((s) => s.where.replace(/:\d+$/, ''));
  for (const file of ['docs/reverse-proxy.md', 'docs/unraid.md', 'web/components/setup/Unraid.tsx']) {
    assert.ok(where.includes(file), file);
  }
  const recipes = snippets().filter((s) => /location \/api\/ \{/.test(s.text));
  assert.equal(recipes.length, 2, 'nginx and Nginx Proxy Manager');
});

for (const snippet of snippets()) {
  test(`${snippet.where}: every proxied location forwards the client`, () => {
    visit(parse(snippet.text), [], [], (level, path, effective, own) => {
      const where = `${snippet.where} ${path.join(' > ') || '(top of the snippet)'}`;
      // A level with any header of its own keeps none of its parent's.
      if (own) assert.deepEqual(missing(effective), [], `${where} sets headers of its own, so it must repeat these`);
      if (level.some((d) => d.name === 'proxy_pass')) assert.deepEqual(missing(effective), [], `${where} proxies without`);
    });
  });
}

// With Websockets Support on, NPM's proxy_host.conf puts its own
// `proxy_http_version 1.1;` at server level just above the Advanced tab, and
// nginx refuses a second one at the same level: `nginx -t` fails and NPM takes
// the whole proxy host offline. A location may still set its own.
test('the Nginx Proxy Manager snippets leave proxy_http_version to NPM at server level', () => {
  const npm = snippets().filter((s) => /SUBWAVE_HOST|YOUR-UNRAID-IP/.test(s.text));
  assert.equal(npm.length, 3, 'the NPM recipe and the two Unraid stream blocks');
  for (const snippet of npm) {
    assert.deepEqual(parse(snippet.text).filter((d) => d.name === 'proxy_http_version').map(label), [], snippet.where);
  }
});

// The fix for the API route must not be to drop the live mic's upgrade.
test('the API route still passes the live mic\'s WebSocket upgrade', () => {
  for (const snippet of snippets().filter((s) => /location \/api\/ \{/.test(s.text))) {
    const api = parse(snippet.text).find((d) => d.name === 'location' && d.args.join(' ') === '/api/');
    assert.ok(api?.block, snippet.where);
    const headers = headersOf(api.block);
    assert.ok(headers.some(([n, v]) => n === 'upgrade' && v === '$http_upgrade'), `${snippet.where} Upgrade`);
    assert.ok(headers.some(([n, v]) => n === 'connection' && v === '$http_connection'), `${snippet.where} Connection`);
    assert.ok(api.block.some((d) => label(d) === 'proxy_http_version 1.1'), `${snippet.where} HTTP/1.1`);
  }
});
