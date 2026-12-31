// The per-file watchdog's reading of the process table (test-utils/
// file-watchdog.ts, #2576): which processes run which test file, and the tree
// it kills, and that it says so when it can't watch at all. Killing itself is
// proven by hand against a file that never exits, since a test that does it
// would be one.
//
// Run: npm test -- file-watchdog
import assert from 'node:assert/strict';
import test from 'node:test';
import { descendants, fileProcesses, parsePs, startFileWatchdog } from './test-utils/file-watchdog.js';

const A = '/repo/controller/scripts/library-mount.test.ts';
const B = '/repo/controller/scripts/library-mount-drain.test.ts';

const table = parsePs([
  '    1     0 /sbin/init',
  '  100     1 node --import tsx --test --test-concurrency=4 --test-reporter=spec ' + `${A} ${B}`,
  '  200   100 /usr/bin/node --test-isolation=process --test-timeout=180000 ' + A,
  '  300   100 /usr/bin/node --test-isolation=process --test-timeout=180000 ' + B,
  '  210   200 /usr/bin/node router/dist/main.js',
  '  211   210 sh -c sleep 999',
  '  220   200 /usr/bin/node -e setInterval(() => {}, 1000)',
  '  400     1 /usr/bin/node --test-isolation=process ' + A,
  'garbage line',
  '',
].join('\n'));

test('ps output parses to pid, parent and the whole command line', () => {
  assert.equal(table.length, 8);
  assert.deepEqual(table[2], { pid: 200, ppid: 100, args: `/usr/bin/node --test-isolation=process --test-timeout=180000 ${A}` });
  assert.deepEqual(table[5], { pid: 211, ppid: 210, args: 'sh -c sleep 999' });
});

test('a file process is a direct child of node --test whose last argument is the file', () => {
  const found = fileProcesses(table, 100, [A, B]);
  assert.deepEqual([...found], [[200, A], [300, B]]);
});

test('one file name ending another is not taken for it', () => {
  const drain = '/repo/controller/scripts/x-library-mount.test.ts';
  assert.deepEqual([...fileProcesses(table, 100, [drain])], []);
});

test('the same file under another parent is not this run\'s', () => {
  assert.equal(fileProcesses(table, 100, [A]).has(400), false);
});

test('the tree comes deepest first, and never takes in the file or its siblings', () => {
  const tree = descendants(table, 200);
  assert.deepEqual(new Set(tree), new Set([210, 211, 220]));
  assert.ok(tree.indexOf(211) < tree.indexOf(210), 'a grandchild before its parent');
  assert.deepEqual(descendants(table, 300), []);
});

const never = () => { throw new Error('nothing is killed'); };

test('on Windows the watchdog says once, at the start, that it is off', () => {
  const told: string[] = [];
  const stop = startFileWatchdog({
    runnerPid: 100, files: [A], limitMs: 1, onKill: never, platform: 'win32',
    onUnavailable: reason => told.push(reason),
    readTable: async () => { throw new Error('Windows never reads the table'); },
  });
  stop();
  assert.equal(told.length, 1);
  assert.match(told[0], /Windows/);
});

test('a process table it cannot read is told once, however many polls fail', async () => {
  const told: string[] = [];
  let reads = 0;
  const stop = startFileWatchdog({
    runnerPid: 100, files: [A], limitMs: 1, pollMs: 5, onKill: never, platform: 'linux',
    onUnavailable: reason => told.push(reason),
    readTable: async () => { reads += 1; return 'ps failed: spawn ps ENOENT'; },
  });
  while (reads < 5) await new Promise(resolve => setTimeout(resolve, 5));
  stop();
  assert.deepEqual(told, ['ps failed: spawn ps ENOENT']);
});
