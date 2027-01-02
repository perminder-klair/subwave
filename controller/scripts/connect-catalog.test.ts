// Drift guard for the Connect catalog. Run: `npm test -- connect-catalog`
// (also picked up by `npm test`, which auto-discovers scripts/*.test.ts).
//
// The catalog (src/connect/catalog.ts) is hand-curated, so a renamed or removed
// route would silently leave a dead entry in the admin explorer + the OpenAPI
// export. This walks the REAL Express routers the catalog documents and asserts
// every catalog endpoint still resolves to a live route. It does NOT require
// full coverage — the catalog is an intentional integration subset — only that
// nothing it lists has drifted away.
//

import test from 'node:test';
import assert from 'node:assert/strict';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ENDPOINTS, MCP_TOOLS } from '../src/connect/catalog.js';
import { toOpenApi } from '../src/connect/openapi.js';
import { registerSubwaveTools } from '../src/mcp/tools.js';
import type { SubwaveClient } from '../src/mcp/client.js';

// Every route module that carries a documented endpoint. Import them and merge
// their router stacks into one "METHOD path" set of real routes.
import { router as publicRouter } from '../src/routes/public.js';
import { router as alexaRouter } from '../src/routes/alexa.js';
import { router as requestRouter } from '../src/routes/request.js';
import { router as djOnAirRouter } from '../src/routes/dj/on-air.js';
import { router as djQueueRouter } from '../src/routes/dj/queue.js';
import { router as djSkillsRouter } from '../src/routes/dj/skills.js';
import { requireAdmin } from '../src/middleware/auth.js';
import { QUEUE_EDIT_REFUSALS, QUEUE_CLEAR_KEPT_REASONS } from '../src/schemas/queue-edit.js';
import { router as sfxRouter } from '../src/routes/sfx.js';
import { router as jinglesRouter } from '../src/routes/jingles.js';
import { router as statsRouter } from '../src/routes/stats.js';
import { router as listenersRouter } from '../src/routes/listeners.js';
import { router as lyricsRouter } from '../src/routes/lyrics.js';
import { router as libraryCatalogueRouter } from '../src/routes/library/catalogue.js';
import { router as libraryBrowseRouter } from '../src/routes/library/browse.js';
import { router as libraryMixesRouter } from '../src/routes/library/mixes.js';
import { router as libraryMatchRouter } from '../src/routes/library/match.js';
import { router as libraryPeaksRouter } from '../src/routes/library/peaks.js';
import { router as nowPlayingPeaksRouter } from '../src/routes/now-playing-peaks.js';
import { router as nextTracksRouter } from '../src/routes/next-tracks.js';

// Collect "GET /now-playing"-style keys from a router's stack.
function routeKeys(router: any): Set<string> {
  const keys = new Set<string>();
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const path: string = layer.route.path;
    for (const method of Object.keys(layer.route.methods)) {
      if (layer.route.methods[method]) keys.add(`${method.toUpperCase()} ${path}`);
    }
  }
  return keys;
}

const real = new Set<string>();
for (const r of [publicRouter, alexaRouter, requestRouter, djOnAirRouter, djQueueRouter, djSkillsRouter, sfxRouter, jinglesRouter, statsRouter, listenersRouter, lyricsRouter, libraryCatalogueRouter, libraryBrowseRouter, libraryMixesRouter, libraryMatchRouter, libraryPeaksRouter, nowPlayingPeaksRouter, nextTracksRouter]) {
  for (const k of routeKeys(r)) real.add(k);
}

for (const ep of ENDPOINTS) {
  const key = `${ep.method} ${ep.path}`;
  test(`${key} exists in a router`, () => {
    assert.ok(real.has(key), `catalog documents ${key} but no router serves it`);
  });
}

// The other direction, for one family: the catalog is a curated subset, but
// every admin queue route (`/dj/queue*` in routes/dj/queue.ts) belongs in it. They
// are what an external tool needs to build a show around the queue, and three
// of them were once findable only by reading the source (#2550).
test('every admin /dj/queue* route in routes/dj/queue.ts is in the catalog', () => {
  const documented = new Set(ENDPOINTS.map(ep => `${ep.method} ${ep.path}`));
  const adminQueueRoutes: string[] = [];
  for (const layer of (djQueueRouter as any).stack) {
    const route = layer.route;
    if (!route || typeof route.path !== 'string' || !route.path.startsWith('/dj/queue')) continue;
    if (!route.stack.some((l: any) => l.handle === requireAdmin)) continue;
    for (const method of Object.keys(route.methods)) {
      if (route.methods[method]) adminQueueRoutes.push(`${method.toUpperCase()} ${route.path}`);
    }
  }
  assert.ok(adminQueueRoutes.length >= 6, `found only ${adminQueueRoutes.length} admin /dj/queue* routes: is requireAdmin still matched?`);
  const missing = adminQueueRoutes.filter(k => !documented.has(k));
  assert.deepEqual(missing, [], `admin queue routes missing from connect/catalog.ts: ${missing.join(', ')}`);
});

// The queue-edit entries name the ids and refusals a client acts on (#2550).
// The reason lists come from schemas/queue-edit.ts, so a new refusal fails
// here until the catalog says what it means.
test('the queue-edit entries document their ids and refusals', () => {
  const find = (method: string, path: string) => {
    const ep = ENDPOINTS.find(e => e.method === method && e.path === path);
    assert.ok(ep, `${method} ${path} is documented`);
    return ep;
  };
  const remove = find('DELETE', '/dj/queue/:trackId');
  assert.deepEqual(remove.queryParams?.map(p => p.name), ['qid', 'expectRev']);
  // Removal cancels a whole Flow, so it cannot answer flow, ai-pick or out-of-range.
  const removeReasons = ['already-playing', ...QUEUE_EDIT_REFUSALS.filter(r => r !== 'ai-pick' && r !== 'out-of-range' && r !== 'flow')];
  for (const reason of removeReasons) {
    assert.ok(remove.description.includes(reason), `DELETE names ${reason}`);
  }
  const move = find('POST', '/dj/queue/move');
  assert.equal(move.bodyExample?.to, 'next', 'the move example is the play-next press');
  for (const reason of QUEUE_EDIT_REFUSALS) {
    assert.match(move.description, new RegExp(`\`${reason}\``), `move names ${reason}`);
  }
  const clear = find('POST', '/dj/queue/clear');
  for (const reason of QUEUE_CLEAR_KEPT_REASONS) {
    assert.match(clear.description, new RegExp(`\`${reason}\``), `clear names kept reason ${reason}`);
  }
  const state = find('GET', '/state');
  const row = (state.responseExample as any).upcoming[0];
  for (const key of ['qid', 'subsonic_id', 'queuedAt', 'sent', 'airsAt']) assert.ok(key in row, `/state's upcoming example shows ${key}`);
  assert.ok('queueRev' in (state.responseExample as any), "/state's example shows queueRev");
});

test('generates a 3.1.0 doc with a server + every endpoint', () => {
  const doc = toOpenApi('https://radio.example.com');
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.servers[0].url, 'https://radio.example.com/api');
  const opCount = Object.values(doc.paths).reduce((n, ops) => n + Object.keys(ops).length, 0);
  assert.equal(opCount, ENDPOINTS.length, 'every catalog endpoint should map to one operation');
});
// The /api prefix lives on the SERVER url and NOT on each path key. Putting
// it in both resolves to /api/api/..., and a doc that disagrees with the
// module's own header comment is how a client gets generated against the
// wrong base — this pins which half carries it.
test('the /api prefix rides on servers[0], never on the path keys', () => {
  const doc = toOpenApi('https://radio.example.com');
  assert.equal(doc.servers[0].url, 'https://radio.example.com/api');
  const prefixed = Object.keys(doc.paths).filter(p => p.startsWith('/api/'));
  assert.deepEqual(prefixed, [], 'path keys are prefix-free');
  assert.ok(doc.paths['/similar-tracks'], 'station-gated read is keyed prefix-free');
  assert.ok(doc.paths['/health'], 'public read is keyed prefix-free');
});
test('Express :id path params become {id}', () => {
  const doc = toOpenApi('https://radio.example.com');
  assert.ok(doc.paths['/request/{id}'], ':id should be rewritten to {id}');
  assert.ok(!Object.keys(doc.paths).some(p => p.includes(':')), 'no raw :param should leak');
});
test('admin endpoints carry basicAuth, public ones do not', () => {
  const doc = toOpenApi('https://radio.example.com');
  const search = doc.paths['/dj/search']?.get as any;
  assert.deepEqual(search.security, [{ basicAuth: [] }], '/dj/search is admin');
  const health = doc.paths['/health']?.get as any;
  assert.equal(health.security, undefined, '/health is public');
});
// A station-gated read is open on a public station, so its requirement must
// be OPTIONAL — the empty object first. Emitting only { stationAuth: [] }
// makes every generated client demand a password most stations don't have.
test('station-gated endpoints declare an OPTIONAL apiKey requirement', () => {
  const doc = toOpenApi('https://radio.example.com');
  const similar = doc.paths['/similar-tracks']?.get as any;
  assert.deepEqual(similar.security, [{}, { stationAuth: [] }], '/similar-tracks is station-gated');
  assert.equal(doc.components.securitySchemes.stationAuth.name, 'x-station-auth');
});

// MCP_TOOLS is a hand-maintained mirror of the tools registerSubwaveTools
// actually registers; assert the two sets match exactly. A stub server
// captures names — no transport, no client calls.
test('MCP_TOOLS mirrors registerSubwaveTools exactly', () => {
  const registered: string[] = [];
  const stub = { registerTool: (name: string) => { registered.push(name); } } as unknown as McpServer;
  registerSubwaveTools(stub, {} as SubwaveClient);
  const documented = MCP_TOOLS.map(t => t.name);
  assert.deepEqual(
    [...registered].sort(),
    [...documented].sort(),
    'catalog MCP_TOOLS and registerSubwaveTools disagree',
  );
});

// POST /dj/skip takes an optional `expectId` (#2017) and both entries say so.
// The endpoint carries no bodyExample on purpose: the playground pre-fills its
// body from it, and a sample id would turn the default press into a refused
// targeted skip instead of the bare skip it has always sent.
test('the /dj/skip entries document expectId, and the playground default stays a bare skip', () => {
  const skip = ENDPOINTS.find(ep => ep.method === 'POST' && ep.path === '/dj/skip');
  assert.ok(skip, '/dj/skip is documented');
  assert.match(skip.description, /expectId/);
  assert.match(skip.description, /409/);
  assert.equal(skip.bodyExample, undefined);
  const tool = MCP_TOOLS.find(t => t.name === 'subwave_skip_track');
  assert.ok(tool);
  assert.match(tool.description, /expectId/);
  const op = toOpenApi('https://radio.example.com').paths['/dj/skip']?.post as any;
  assert.equal(op?.requestBody, undefined, 'no example body for a generated client to send by default');
});
