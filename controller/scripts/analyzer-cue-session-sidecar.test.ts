import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

test('cue transport binds settlement to the admitting sidecar process and request', async () => {
  let boot = 'a'.repeat(32);
  let capable = true;
  let mode: 'hold' | 'reject' | 'failure' | 'proxy' = 'hold';
  let state = 'running';
  let replica = false;
  let requestId = '';
  let probes = 0;
  let requests = 0;
  let release!: () => void;
  let held = new Promise<void>(resolve => { release = resolve; });
  let entered: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const send = (value: object) => res.end(JSON.stringify(value));
    if (req.url === '/health') return send({ ok: true, engines: ['analyze'],
      analyze_stem_beats_enrichment_capable: capable, ...(boot ? { cue_enrichment_session: boot } : {}) });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/cue-enrichment/status') {
      probes++;
      return send({ session: replica ? 'b'.repeat(32) : body.session, request: body.request, state });
    }
    requests++;
    requestId = body.cue_request;
    const receipt = { session: body.cue_session, request: requestId, state: 'completed' };
    if (mode === 'hold') { entered?.(); await held; }
    if (mode === 'proxy') { res.statusCode = 502; return send({ detail: 'proxy' }); }
    if (mode === 'reject') receipt.state = 'not-dispatched';
    return send({ ok: true, cue_receipt: receipt,
      facets: { [body.facets[0]]: { status: mode === 'failure' ? 'failed' : 'unavailable' } } });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  process.env.ANALYZE_URL = `http://127.0.0.1:${address.port}`;
  const a = await import('../src/music/analyzer.js');
  const grid = {} as Parameters<typeof a.requestCueEnrichment>[1];
  const rejected = (dispatched: boolean) => (e: unknown) =>
    e instanceof a.CueDispatchError && e.dispatched === dispatched;
  try {
    await a.resolveBackend();
    const first = a.cueEnrichmentCapability();
    assert.equal(first, 'sidecar-v1:' + boot);
    await assert.rejects(a.requestCueEnrichment('fixture', grid, Date.now() + 120), rejected(true));
    assert.match(requestId, /^[a-f0-9]{32}$/);
    await a.refreshCapabilities();
    assert.equal(a.cueEnrichmentCapability(), first);
    assert.equal(await a.cueSessionSettled(first!, requestId), false);
    replica = true;
    state = 'completed';
    assert.equal(await a.cueSessionSettled(first!, requestId), false, 'another replica cannot acknowledge');
    replica = false;
    release();
    await delay(10);
    assert.equal(await a.cueSessionSettled(first!, requestId), true);
    mode = 'reject';
    await assert.rejects(a.requestCueSource('fixture', 'beat_grid_source', undefined, undefined, undefined, Date.now() + 2000), rejected(false));
    mode = 'failure';
    assert.equal((await a.requestCueEnrichment('fixture', grid, Date.now() + 2000))?.status, 'failed');
    mode = 'proxy';
    await assert.rejects(a.requestCueSource('fixture', 'beat_grid_source', undefined, undefined, undefined, Date.now() + 2000), rejected(true));
    await assert.rejects(a.requestCueEnrichment('fixture', grid, Date.now() - 1), rejected(false));
    mode = 'hold';
    held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const late = a.requestCueEnrichment('fixture', grid, Date.now() + 2000);
    await started;
    boot = 'b'.repeat(32);
    await a.refreshCapabilities();
    assert.notEqual(a.cueEnrichmentCapability(), first);
    release();
    await assert.rejects(late, (e: unknown) => e instanceof a.CueDispatchError && e.dispatched && e.settled);
    replica = true;
    assert.equal(await a.cueSessionSettled(first!, requestId), false, 'new boot is not proof of old work ending');
    boot = '';
    await a.refreshCapabilities();
    assert.equal(a.cueEnrichmentCapability(), null, 'old sidecar without identity is ineligible');
    boot = 'b'.repeat(32);
    capable = false;
    await a.refreshCapabilities();
    assert.equal(a.cueEnrichmentCapability(), null);
    assert.equal(requests, 5, 'status probes never dispatch audio work');
    assert.equal(probes, 4);
  } finally {
    release();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
