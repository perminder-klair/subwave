import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

test('same-capability replacement has a distinct execution session', async () => {
  const dir = createTempDir(join(tmpdir(), 'cue-session-'));
  const worker = join(dir, 'worker.py');
  writeFileSync(worker, `import json, sys, time
ready = {'ready': True, 'stem_beats_enrichment_capable': True}
print(json.dumps(ready), flush=True)
for line in sys.stdin:
    req = json.loads(line)
    print(json.dumps(ready), flush=True)
    if 'terminal' in str(req.get('url', '')):
        print(json.dumps({'id': req['id'], 'ok': False}), flush=True)
        continue
    if req.get('facets') in (['stem_beats_cue_enrichment'], ['beat_grid_source']):
        time.sleep(0.6)
    print(json.dumps({'id': req['id'], 'ok': True}), flush=True)
`);
  const server = createServer((_, res) => res.end(JSON.stringify({ ok: true, engines: [] })));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  process.env.STATE_DIR = dir;
  process.env.ANALYZE_URL = `http://127.0.0.1:${address.port}`;
  process.env.ANALYZE_PYTHON = '/usr/bin/python3';
  process.env.ANALYZE_WORKER = worker;
  const analyzer = await import('../src/music/analyzer.js');
  try {
    await analyzer.analyzePath(join(dir, 'synthetic'));
    const first = analyzer.cueEnrichmentCapability();
    assert.ok(first);
    await analyzer.analyzePath(join(dir, 'synthetic'));
    assert.equal(analyzer.cueEnrichmentCapability(), first, 'repeated ready is the same child');
    const grid = {} as Parameters<typeof analyzer.requestCueEnrichment>[1];
    assert.equal((await analyzer.requestCueEnrichment('terminal', grid, Date.now() + 2000))?.status, 'failed');
    assert.equal((await analyzer.requestCueSource('terminal', 'beat_grid_source', undefined, undefined, undefined, Date.now() + 2000))?.status, 'failed');
    await assert.rejects(analyzer.requestCueEnrichment('fixture', grid, Date.now() + 100),
      (err: unknown) => err instanceof analyzer.CueDispatchError && err.dispatched && err.session === first);
    assert.equal(await analyzer.cueSessionSettled(first, null), false);
    analyzer.shutdown();
    await analyzer.analyzePath(join(dir, 'synthetic'));
    const second = analyzer.cueEnrichmentCapability();
    assert.ok(second);
    assert.notEqual(second, first, 'a replacement advertising the same capability must be distinguishable');
    for (let i = 0; i < 50 && !analyzer.cueSessionRetired(first); i++) await delay(10);
    assert.equal(await analyzer.cueSessionSettled(first, null), true);
    await assert.rejects(analyzer.requestCueSource('fixture', 'beat_grid_source', undefined, undefined, undefined, Date.now() + 100),
      (err: unknown) => err instanceof analyzer.CueDispatchError && err.dispatched && err.session === second);
    analyzer.shutdown();
    await analyzer.analyzePath(join(dir, 'synthetic'));
    for (let i = 0; i < 50 && !analyzer.cueSessionRetired(second); i++) await delay(10);
    assert.equal(await analyzer.cueSessionSettled(second, null), true);
  } finally {
    analyzer.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeTempDir(dir);
  }
});
