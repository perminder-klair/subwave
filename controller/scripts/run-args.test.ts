// scripts/run-tests.ts argument parsing: --jobs / -j / --jobs=, TEST_CONCURRENCY,
// --file-timeout / TEST_FILE_TIMEOUT and the name filter. A bad value is refused,
// never clamped to a serial run or a watchdog-free one.
import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import test from 'node:test';
import { DEFAULT_FILE_TIMEOUT_SECONDS, DEFAULT_JOBS, defaultJobs, parseRunArgs } from './test-utils/run-args.js';

const noEnv = {};
const fileTimeoutMs = DEFAULT_FILE_TIMEOUT_SECONDS * 1000;

test('no flag and no TEST_CONCURRENCY runs four files at a time, never more than the CPUs', () => {
  assert.equal(DEFAULT_JOBS, 4);
  assert.equal(defaultJobs(), Math.min(4, availableParallelism()));
  assert.deepEqual(parseRunArgs([], noEnv), { jobs: defaultJobs(), filter: undefined, fileTimeoutMs });
  assert.deepEqual(parseRunArgs(['picker'], noEnv), { jobs: defaultJobs(), filter: 'picker', fileTimeoutMs });
});

test('--jobs 1 is the serial run', () => {
  assert.equal(parseRunArgs(['--jobs', '1'], noEnv).jobs, 1);
  assert.equal(parseRunArgs([], { TEST_CONCURRENCY: '1' }).jobs, 1);
});

test('every spelling of the flag sets the job count, on either side of the filter', () => {
  assert.deepEqual(parseRunArgs(['--jobs', '3'], noEnv), { jobs: 3, filter: undefined, fileTimeoutMs });
  assert.deepEqual(parseRunArgs(['-j', '3', 'picker'], noEnv), { jobs: 3, filter: 'picker', fileTimeoutMs });
  assert.deepEqual(parseRunArgs(['picker', '--jobs=4'], noEnv), { jobs: 4, filter: 'picker', fileTimeoutMs });
  assert.equal(parseRunArgs(['--jobs', 'auto'], noEnv).jobs, availableParallelism());
  assert.equal(parseRunArgs(['--jobs=auto'], noEnv).jobs, availableParallelism());
});

test('only the first leftover argument is the filter', () => {
  assert.equal(parseRunArgs(['picker', 'queue'], noEnv).filter, 'picker');
});

test('TEST_CONCURRENCY applies without a flag, and an empty one means the default', () => {
  assert.equal(parseRunArgs([], { TEST_CONCURRENCY: '5' }).jobs, 5);
  assert.equal(parseRunArgs([], { TEST_CONCURRENCY: 'auto' }).jobs, availableParallelism());
  assert.equal(parseRunArgs([], { TEST_CONCURRENCY: '' }).jobs, defaultJobs());
});

test('the flag beats TEST_CONCURRENCY, which is then not read at all', () => {
  assert.equal(parseRunArgs(['--jobs', '2'], { TEST_CONCURRENCY: '5' }).jobs, 2);
  assert.equal(parseRunArgs(['--jobs', '2'], { TEST_CONCURRENCY: 'abc' }).jobs, 2);
});

test('a flag with no value is refused, not run serially', () => {
  for (const args of [['picker', '-j'], ['--jobs'], ['--jobs='], ['--jobs', '']]) {
    assert.throws(() => parseRunArgs(args, noEnv), /--jobs must be a positive integer or "auto", got ""/,
      JSON.stringify(args));
  }
});

test('a value that is not plain digits for a positive integer is refused', () => {
  for (const value of ['0', 'x', '-2', '1.5', '0x10', '1e1', ' 4 ', '+4', '99999999999999999999']) {
    assert.throws(() => parseRunArgs(['--jobs', value], noEnv), /--jobs must be a positive integer/, value);
    assert.throws(() => parseRunArgs([`--jobs=${value}`], noEnv), /--jobs must be a positive integer/, value);
    assert.throws(() => parseRunArgs([], { TEST_CONCURRENCY: value }), /TEST_CONCURRENCY must be a positive integer/, value);
  }
  assert.throws(() => parseRunArgs(['-j', 'picker'], noEnv), /got "picker"/);
});

test('every occurrence of the flag is checked, and the last one wins', () => {
  assert.equal(parseRunArgs(['--jobs', '2', '-j', '3'], noEnv).jobs, 3);
  assert.throws(() => parseRunArgs(['--jobs', 'x', '--jobs', '2'], noEnv), /got "x"/);
  assert.throws(() => parseRunArgs(['--jobs=2', '-j'], noEnv), /got ""/);
});

test('a count glued to -j is refused by name, not taken as a filter', () => {
  for (const arg of ['-j4', '-j=4', '--jobs4']) {
    assert.throws(() => parseRunArgs([arg], noEnv), new RegExp(`Unknown option "${arg}": give the count as its own argument`), arg);
  }
});

test('--file-timeout and TEST_FILE_TIMEOUT set the file watchdog in seconds, and the flag wins', () => {
  assert.equal(parseRunArgs(['--file-timeout', '30'], noEnv).fileTimeoutMs, 30_000);
  assert.equal(parseRunArgs(['picker', '--file-timeout=45'], noEnv).fileTimeoutMs, 45_000);
  assert.equal(parseRunArgs(['picker', '--file-timeout=45'], noEnv).filter, 'picker');
  assert.equal(parseRunArgs([], { TEST_FILE_TIMEOUT: '60' }).fileTimeoutMs, 60_000);
  assert.equal(parseRunArgs([], { TEST_FILE_TIMEOUT: '' }).fileTimeoutMs, fileTimeoutMs);
  assert.equal(parseRunArgs(['--file-timeout', '20'], { TEST_FILE_TIMEOUT: 'abc' }).fileTimeoutMs, 20_000);
});

test("'off' turns the file watchdog off", () => {
  assert.equal(parseRunArgs(['--file-timeout', 'off'], noEnv).fileTimeoutMs, null);
  assert.equal(parseRunArgs([], { TEST_FILE_TIMEOUT: 'off' }).fileTimeoutMs, null);
});

test('a file timeout with no value, or not plain digits, is refused', () => {
  for (const args of [['--file-timeout'], ['--file-timeout='], ['picker', '--file-timeout']]) {
    assert.throws(() => parseRunArgs(args, noEnv), /--file-timeout must be a positive number of seconds or "off", got ""/,
      JSON.stringify(args));
  }
  for (const value of ['0', 'x', '-2', '1.5', '1e3', 'OFF']) {
    assert.throws(() => parseRunArgs(['--file-timeout', value], noEnv), /--file-timeout must be a positive number of seconds/, value);
    assert.throws(() => parseRunArgs([], { TEST_FILE_TIMEOUT: value }), /TEST_FILE_TIMEOUT must be a positive number of seconds/, value);
  }
  assert.throws(() => parseRunArgs(['--file-timeout600'], noEnv), /Unknown option "--file-timeout600": give the seconds as their own argument/);
});
