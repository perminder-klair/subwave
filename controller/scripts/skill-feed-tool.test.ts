// The generic feed tool — issue #1616.
//
// `feed:` / `feedMaxItems:` used to be config for ONE hand-written tool.mjs (the
// built-in news skill's). A custom skill could declare both, have them validate,
// save and read back through every route, and still reach the model with no feed
// content and no `skill_<name>` tool at all — a config field that did nothing,
// discoverable only by diffing an exported LLM prompt against the SKILL.md's own
// claims. This pins the mechanism the declaration now drives.
//
// The feed is served from a loopback HTTP server rather than stubbed, so the
// fetch/parse/dedupe path is exercised end to end without reaching the network.
//
// The merge deadline runs at TEST_DEADLINE_MS here, not its 6 s: what the
// bad-feed cases pin is the order (a further feed fails at the merge deadline,
// before the 8 s tool wrapper gives up), and one test pins the real figures.
//
// Run: `npm test -- skill-feed-tool`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AddressInfo } from 'node:net';

// config.ts and everything under it resolve state paths at module scope, so
// STATE_DIR and the fixtures must exist before the dynamic imports below.
const STATE_DIR = createTempDir(join(tmpdir(), 'skill-feed-tool-'));
const TEST_DEADLINE_MS = 300;
// Answers well after the shortened deadline, as a feed at 9 s does after 6 s.
const SLOW_FEED_MS = 1_500;
process.env.STATE_DIR = STATE_DIR;

// ---------------------------------------------------------------------------
// A loopback feed. `/rss` serves `items` RSS 2.0 entries; `/atom` the same
// content as Atom, so the generated tool is pinned against both dialects.
// ---------------------------------------------------------------------------
function rss(count: number, prefix: string): string {
  const items = Array.from({ length: count }, (_, i) =>
    `<item><title>${prefix} ${i + 1}</title><description>Blurb ${i + 1}</description></item>`).join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>${items}</channel></rss>`;
}

function atom(count: number, prefix: string): string {
  const entries = Array.from({ length: count }, (_, i) =>
    `<entry><title>${prefix} ${i + 1}</title><summary>Blurb ${i + 1}</summary></entry>`).join('');
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`;
}

let requests = 0;
let flakyDown = false;
const server: Server = createServer((req, res) => {
  requests++;
  const path = (req.url || '').split('?')[0];
  if (path === '/atom') {
    res.writeHead(200, { 'content-type': 'application/atom+xml' });
    res.end(atom(4, 'Atom'));
    return;
  }
  if (path === '/other') {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(rss(3, 'Story'));
    return;
  }
  if (path === '/empty') {
    // A well-formed feed that simply has nothing in it.
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(rss(0, 'Story'));
    return;
  }
  if (path === '/dated') {
    // Two fresh, one undated, two stale (a search feed ignoring its window).
    const day = 86_400_000;
    const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toUTCString();
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Dated</title>`
      + `<item><title>Old festival</title><pubDate>${at(90)}</pubDate></item>`
      + `<item><title>Tonight's talk</title><pubDate>${at(1)}</pubDate></item>`
      + `<item><title>Undated notice</title></item>`
      + `<item><title>Last spring</title><pubDate>${at(200)}</pubDate></item>`
      + `<item><title>Film festival</title><pubDate>${at(3)}</pubDate></item>`
      + `</channel></rss>`);
    return;
  }
  if (path === '/dated2') {
    // The second feed of the search-feed case: as stale, in its own way.
    const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toUTCString();
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Dated too</title>`
      + `<item><title>Last winter</title><pubDate>${at(120)}</pubDate></item>`
      + `<item><title>Market day</title><pubDate>${at(2)}</pubDate></item>`
      + `<item><title>Last month</title><pubDate>${at(30)}</pubDate></item>`
      + `</channel></rss>`);
    return;
  }
  if (path === '/late') {
    // 22:30 UTC on the 30th is already the 31st in Athens (UTC+2).
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Late</title>`
      + `<item><title>Late story</title><pubDate>Fri, 30 Oct 2026 22:30:00 GMT</pubDate></item>`
      + `</channel></rss>`);
    return;
  }
  if (path === '/dateonly') {
    // A Dublin Core day and an RSS day with no clock, then a real moment that
    // happens to fall on UTC midnight, which must stay a moment.
    res.writeHead(200, { 'content-type': 'application/rdf+xml' });
    res.end(`<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">`
      + `<item><title>Dublin Core day</title><dc:date>2026-10-30</dc:date></item>`
      + `<item><title>RSS day</title><pubDate>Fri, 30 Oct 2026</pubDate></item>`
      + `<item><title>Midnight moment</title><dc:date>2026-10-30T00:00:00Z</dc:date></item>`
      + `</rdf:RDF>`);
    return;
  }
  if (path === '/padded') {
    // Runs of spaces inside the stamp, where trimming the value can't reach them.
    const pad = ' '.repeat(200_000);
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Padded</title>`
      + `<item><title>Padded day</title><pubDate>30 Oct${pad}2026</pubDate></item>`
      + `<item><title>Padded zone</title><pubDate>30 Oct 2026${pad}GMT</pubDate></item>`
      + `<item><title>Padded both</title><pubDate>30${pad}Oct${pad}2026${pad}GMT</pubDate></item>`
      + `</channel></rss>`);
    return;
  }
  if (path === '/dateonly-zoned') {
    // Days with no clock that still name a zone, then a real moment with one.
    res.writeHead(200, { 'content-type': 'application/rdf+xml' });
    res.end(`<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">`
      + `<item><title>GMT day</title><pubDate>30 Oct 2026 GMT</pubDate></item>`
      + `<item><title>UTC day</title><pubDate>Fri, 30 Oct 2026 UTC</pubDate></item>`
      + `<item><title>EST day</title><pubDate>30 Oct 2026 EST</pubDate></item>`
      + `<item><title>Z day</title><dc:date>2026-10-30Z</dc:date></item>`
      + `<item><title>Lower z day</title><dc:date>2026-10-30z</dc:date></item>`
      + `<item><title>Spaced GMT day</title><dc:date>2026-10-30 GMT</dc:date></item>`
      + `<item><title>Clock and zone</title><pubDate>Fri, 30 Oct 2026 02:00:00 GMT</pubDate></item>`
      + `</rdf:RDF>`);
    return;
  }
  if (path === '/local') {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    // "Story 2" repeats an item of /other: merged, it must appear once.
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Local</title>`
      + `<item><title>Local 1</title></item><item><title>Story 2</title></item><item><title>Local 2</title></item>`
      + `</channel></rss>`);
    return;
  }
  if (path === '/html') {
    // A pasted site URL or a challenge page: a 200, with unclosed tags as HTML has.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>Front page</title></head><body><p>Hello<br></body></html>');
    return;
  }
  if (path === '/plain') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Access denied');
    return;
  }
  if (path === '/empty-atom') {
    res.writeHead(200, { 'content-type': 'application/atom+xml' });
    res.end(atom(0, 'Atom'));
    return;
  }
  if (path === '/empty-rdf') {
    res.writeHead(200, { 'content-type': 'application/rdf+xml' });
    res.end('<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>T</title></channel></rdf:RDF>');
    return;
  }
  if (path === '/flaky' && flakyDown) {
    res.writeHead(503);
    res.end('down');
    return;
  }
  if (path.startsWith('/many/')) {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(rss(50, path.slice('/many/'.length)));
    return;
  }
  if (path.startsWith('/boom')) {
    res.writeHead(500);
    res.end('nope');
    return;
  }
  // A host gone dark: it takes the request and never answers.
  if (path === '/hang') return;
  if (path === '/stall') {
    // Headers on time, then a body that never finishes.
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.write('<?xml version="1.0"?><rss version="2.0"><channel>');
    return;
  }
  if (path === '/slow') {
    // Healthy, but it answers after the merge deadline has passed.
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'application/rss+xml' });
      res.end(rss(3, 'Slow'));
    }, SLOW_FEED_MS).unref();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/rss+xml' });
  res.end(rss(10, 'Story'));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as AddressInfo).port;
const feedUrl = (path: string) => `http://127.0.0.1:${port}${path}`;

function writeSkill(slug: string, skillMd: string, tool?: string) {
  const dir = join(STATE_DIR, 'skills', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillMd);
  if (tool) writeFileSync(join(dir, 'tool.mjs'), tool);
}

// The reported shape: a custom skill declaring a feed and nothing else.
writeSkill('giveaway', `---
name: giveaway
label: Giveaway watch
feed: ${feedUrl('/rss')}
---
Report on the contest the feed describes.
`);

// A second feed skill — its dedup memory must not be the first one's.
writeSkill('scoreboard', `---
name: scoreboard
label: Scoreboard
feed: ${feedUrl('/other')}
---
Read the scoreboard.
`);

// feedMaxItems truncates the read, and Atom is one of the dialects the parser
// collapses (a feed: line is operator input, not a promise of RSS 2.0).
writeSkill('atom-two', `---
name: atom-two
label: Atom two
feed: ${feedUrl('/atom')}
feedMaxItems: 2
---
Two at a time.
`);

// A tool.mjs still owns its skill — the generic path must not displace it.
writeSkill('own-tool', `---
name: own-tool
label: Own tool
feed: ${feedUrl('/rss')}
---
Has its own fetcher.
`, `export default async function (_ctx, _state, _services, config) {
  return { mine: true, feed: config.feed };
}
`);

// Keys only the generated tool reads, on skills that keep their own fetcher: one
// that ignores them (news' pre-#1616 tool.mjs is the real case), and one that
// declares a key because it reads it.
writeSkill('own-tool-extras', `---
name: own-tool-extras
label: Own tool extras
feed: ${feedUrl('/rss')}
feed2: ${feedUrl('/other')}
feedMaxAgeDays: 7
---
The generated tool never runs here.
`, `export default async function () { return { mine: true }; }
`);

writeSkill('own-tool-reads', `---
name: own-tool-reads
label: Own tool reads
feed: ${feedUrl('/rss')}
feed2: ${feedUrl('/other')}
---
This tool reads the key it declares.
`, `export const configFields = { feed2: { type: 'url', label: 'Second feed' } };
export default async function (_ctx, _state, _services, config) { return { mine: true, second: config.feed2 }; }
`);

// A feed: line the loader cannot fetch must say so rather than silently
// behaving as if the field were absent — the "fail loudly" half of #1616.
writeSkill('bad-feed', `---
name: bad-feed
label: Bad feed
feed: ftp://example.test/feed.xml
---
Never gets a tool.
`);

const toolConfig = {
  name: 'config-tool',
  label: 'Giveaway watch',
  cooldown: '30m',
  feed: 'https://example.test/giveaways.rss',
  feedMaxItems: '7',
  editorialNote: 'local prizes only',
};

writeSkill('config-tool', `---
name: config-tool
label: Giveaway watch
cooldown: 30m
feed: https://example.test/giveaways.rss
feedMaxItems: 7
editorialNote: local prizes only
---
Share one worthwhile local giveaway when the feed has one.
`, `export default async function (_ctx, _state, _services, config) {
  return { receivedConfig: config };
}
`);

writeSkill('brief-only', `---
name: brief-only
label: Brief only
editorialNote: nothing to fetch
---
Write a timeless line from this brief alone.
`);

// A healthy feed beside one that goes bad in a way the 8 s tool wrapper cannot
// outlast. These run through SKILL.md, the loader and fetchSegmentData, because
// the wrapper is the thing that goes wrong: a direct makeFeedTool call waits.
const BAD_FEEDS = [
  { kind: 'hung-feed2', path: '/hang', case: 'never answers' },
  { kind: 'slow-feed2', path: '/slow', case: 'answers after the deadline' },
  { kind: 'stalled-feed2', path: '/stall', case: 'stalls after its headers' },
];
for (const { kind, path } of BAD_FEEDS) {
  writeSkill(kind, `---
name: ${kind}
label: ${kind}
feed: ${feedUrl('/rss')}
feed2: ${feedUrl(path)}
---
Speak from what answered.
`);
}

// The case the age cap exists for: two search feeds, both mixing in old items.
writeSkill('merged-age', `---
name: merged-age
label: Merged age
feed: ${feedUrl('/dated')}
feed2: ${feedUrl('/dated2')}
feedMaxAgeDays: 7
feedMaxItems: 10
---
Only what is current.
`);

// None of the age or further-feed keys: `published` is not opt-in.
writeSkill('plain-dated', `---
name: plain-dated
label: Plain dated
feed: ${feedUrl('/dated')}
---
Just a feed.
`);

// Two failures behind an empty feed, on paths too long to want in a report.
const LONG_PATH = `/boom/${'a'.repeat(70)}`;
writeSkill('two-down', `---
name: two-down
label: Two down
feed: ${feedUrl('/empty')}
feed2: ${feedUrl(`${LONG_PATH}-one`)}
feed3: ${feedUrl(`${LONG_PATH}-two`)}
---
Two of three are down.
`);

// What must never reach the model: a private token in a feed's path or query, and
// credentials in its URL, which fetch quotes back in its own error.
const TOKEN_PATH = '/boom/secret:abc123/u:me/';
const TOKEN_URL = `${feedUrl(TOKEN_PATH)}?token=querysecret`;
const CREDENTIAL_URL = feedUrl('/rss').replace('http://', 'http://user:hunter2@');
writeSkill('token-alone', `---
name: token-alone
label: Token alone
feed: ${feedUrl('/empty')}
feed2: ${TOKEN_URL}
---
Nothing but the failure to report.
`);
writeSkill('token-beside', `---
name: token-beside
label: Token beside
feed: ${feedUrl('/rss')}
feed2: ${TOKEN_URL}
---
The first feed answers.
`);
writeSkill('credentials-alone', `---
name: credentials-alone
label: Credentials alone
feed: ${feedUrl('/empty')}
feed2: ${CREDENTIAL_URL}
---
Nothing but the failure to report.
`);
writeSkill('credentials-beside', `---
name: credentials-beside
label: Credentials beside
feed: ${feedUrl('/rss')}
feed2: ${CREDENTIAL_URL}
---
The first feed answers.
`);
writeSkill('credentials-single', `---
name: credentials-single
label: Credentials single
feed: ${CREDENTIAL_URL}
---
A single feed takes the same fetch.
`);

writeSkill('all-hung', `---
name: all-hung
label: All hung
feed: ${feedUrl('/hang')}
feed2: ${feedUrl('/stall')}
---
Nothing will answer.
`);

const { queue } = await import('../src/broadcast/queue.js');
const logged: string[] = [];
const realLog = queue.log.bind(queue);
(queue as any).log = (level: string, msg: string) => { logged.push(`${level}: ${msg}`); return realLog(level, msg); };

const { loadSkills, readTemplate } = await import('../src/skills/loader.js');
const { buildSegmentTools, fetchSegmentData } = await import('../src/llm/internal/tools/segment-tools.js');
const {
  resolveFeedConfig, makeFeedTool, hashHeadline, FEED_ITEMS_PER_FIRE,
  MERGED_FEED_DEADLINE_MS, _setMergedFeedDeadlineForTests,
} = await import('../src/skills/feed.js');
// The merge deadline is 6 s in production; a hung feed here fails at TEST_DEADLINE_MS.
_setMergedFeedDeadlineForTests(TEST_DEADLINE_MS);
const { requiresGrounding, standDownReason } = await import('../src/skills/abstain-policy.js');
const { setStationTimezone } = await import('../src/time.js');

const caps = await loadSkills();
const capOf = (kind: string) => caps.find(c => c.kind === kind);

test.after(() => {
  server.closeAllConnections();
  server.close();
});

test('a feed: line alone earns the skill a skill_<name> fetch tool', async () => {
  const cap = capOf('giveaway');
  assert.ok(cap, 'the skill loaded');
  assert.equal(cap.toolName, 'skill_giveaway');
  assert.equal(typeof cap.toolFn, 'function');

  const tools = buildSegmentTools({ time: {} }, {}, [cap]);
  assert.ok(tools.skill_giveaway, 'the generated tool reaches the agent tool set');

  const result: any = await tools.skill_giveaway.execute({});
  assert.equal(result.headlines[0].title, 'Story 1');
  assert.equal(result.headlines[0].detail, 'Blurb 1');
});

test('the operator knobs are offered even before a value exists', () => {
  const cap = capOf('giveaway');
  assert.deepEqual(cap.configFields.map((f: any) => f.key), ['feed', 'feedMaxItems', 'feedMaxAgeDays', 'feed2', 'feed3']);
  const age = cap.configFields.find((f: any) => f.key === 'feedMaxAgeDays');
  assert.deepEqual({ type: age.type, min: age.min, max: age.max, integer: age.integer },
    { type: 'number', min: 1, max: 365, integer: true });
  const max = cap.configFields.find((f: any) => f.key === 'feedMaxItems');
  assert.deepEqual({ type: max.type, min: max.min, max: max.max, integer: max.integer },
    { type: 'number', min: 1, max: 50, integer: true });
});

test('items are burned on read, so a second fire offers the rest', async () => {
  // Its own state object, so this test does not depend on the one above.
  const state: any = {};
  const cap = capOf('giveaway');
  const first: any = await cap.toolFn({}, state);
  assert.equal(first.headlines.length, FEED_ITEMS_PER_FIRE, 'one fire spends at most the per-fire cap');
  assert.deepEqual(first.headlines.map((h: any) => h.title),
    ['Story 1', 'Story 2', 'Story 3', 'Story 4', 'Story 5', 'Story 6']);

  const second: any = await cap.toolFn({}, state);
  assert.deepEqual(second.headlines.map((h: any) => h.title), ['Story 7', 'Story 8', 'Story 9', 'Story 10']);

  // A drained feed is NOT an empty list (#1830): that read as usable data, so a
  // forced run was ordered to speak with no items and invented a headline.
  const third: any = await cap.toolFn({}, state);
  assert.equal(third.available, false, 'nothing fresh left is available:false');
  assert.equal(third.headlines, undefined, 'and carries no headlines key to read as data');
  assert.match(third.reason, /already aired/);
});

test('a feed that fetched fine but was empty from the start is the same answer', async () => {
  const empty = makeFeedTool('empty-feed', { url: feedUrl('/empty'), maxItems: 5 });
  const state: any = {};
  const result: any = await empty({}, state);
  assert.equal(result.available, false);
  assert.match(result.reason, /no items/);
  assert.equal(result.headlines, undefined);
});

test('a drained or empty feed stands a grounded run down through the one chokepoint', async () => {
  // The forced paths (Run now, skill cron, programme beat) and the pool
  // director all ask standDownReason; none of them knows the feed's shape.
  const cap = capOf('giveaway');
  const state: any = {};
  // Two fires spend the 10-item feed; a third has nothing left.
  await cap.toolFn({}, state);
  await cap.toolFn({}, state);
  const drained = await fetchSegmentData(cap, {}, state);
  assert.match(String(standDownReason(cap, drained)), /nothing fresh/);

  const empty = { ...cap, toolFn: makeFeedTool('empty-feed', { url: feedUrl('/empty'), maxItems: 5 }) };
  const none = await fetchSegmentData(empty, {}, {});
  assert.match(String(standDownReason(empty, none)), /nothing fresh/);

  // A fresh fire is still usable data — the change only touches the empty case.
  const fresh = await fetchSegmentData(cap, {}, {});
  assert.equal(standDownReason(cap, fresh), null);

  // An operator who opts the skill out of grounding still gets a run: the
  // shape tells the model why there are no items, it does not silence it.
  const writesAnyway = { ...cap, config: { ...cap.config, requiresData: 'false' } };
  assert.equal(standDownReason(writesAnyway, drained), null);
});

test('two feed skills keep separate dedup memory', async () => {
  const state: any = {};
  const giveaway = capOf('giveaway');
  const scoreboard = capOf('scoreboard');
  await giveaway.toolFn({}, state);
  // Same server, different path — the scoreboard's own items are untouched by
  // the giveaway's burn even though both wrote to the same state object.
  const board: any = await scoreboard.toolFn({}, state);
  assert.deepEqual(board.headlines.map((h: any) => h.title), ['Story 1', 'Story 2', 'Story 3']);
});

test('feedMaxItems truncates the read, and Atom parses like RSS', async () => {
  const cap = capOf('atom-two');
  const result: any = await cap.toolFn({}, {});
  assert.deepEqual(result.headlines.map((h: any) => h.title), ['Atom 1', 'Atom 2']);
});

test('a skill with its own tool.mjs keeps it', async () => {
  const cap = capOf('own-tool');
  const before = requests;
  const result: any = await fetchSegmentData(cap, {}, {});
  assert.deepEqual(result, { mine: true, feed: feedUrl('/rss') });
  assert.equal(requests, before, 'the generic tool never ran');
});

test('an unusable feed: line warns instead of silently doing nothing', () => {
  const cap = capOf('bad-feed');
  assert.ok(cap, 'the skill still loads — a bad knob is not a reason to vanish');
  assert.equal(cap.toolFn, undefined);
  assert.equal(cap.toolName, undefined);
  assert.ok(
    logged.some(l => l.startsWith('warn:') && l.includes('bad-feed') && l.includes('http(s)')),
    `expected a warn naming the skill, got: ${logged.filter(l => l.startsWith('warn:')).join(' | ')}`,
  );
});

test('a feed skill stands down when the fetch fails', async () => {
  const cap = capOf('giveaway');
  assert.equal(requiresGrounding(cap), true, 'a skill speaking from a feed is grounded by default');
  // The segment-tools wrapper turns a throw into the { error } shape the
  // abstain policy reads, rather than letting it escape into the tick.
  const broken = { ...cap, toolFn: makeFeedTool('broken', { url: feedUrl('/boom'), maxItems: 5 }) };
  const data: any = await fetchSegmentData(broken, {}, {});
  assert.match(String(data.error), /500/);
});

test('resolveFeedConfig: absent and cleared are ordinary, unusable is loud', () => {
  assert.deepEqual(resolveFeedConfig({}), { feed: null, warnings: [] });
  assert.deepEqual(resolveFeedConfig({ feed: '   ' }), { feed: null, warnings: [] });
  assert.deepEqual(resolveFeedConfig(null), { feed: null, warnings: [] });

  const notAUrl = resolveFeedConfig({ feed: 'feeds.example.test/rss' });
  assert.equal(notAUrl.feed, null);
  assert.equal(notAUrl.warnings.length, 1);

  const wrongScheme = resolveFeedConfig({ feed: 'file:///etc/passwd' });
  assert.equal(wrongScheme.feed, null);
  assert.match(wrongScheme.warnings[0], /http\(s\)/);
});

test('resolveFeedConfig: feedMaxItems is lenient where the URL is strict', () => {
  const ok = resolveFeedConfig({ feed: 'https://example.test/rss', feedMaxItems: '7' });
  assert.deepEqual(ok, { feed: { url: 'https://example.test/rss', maxItems: 7 }, warnings: [] });

  // Frontmatter arrives as strings; a broken count still has an obvious right
  // answer, so it falls back to the station default and says so.
  for (const bad of ['abc', '0', '51', '2.5']) {
    const res = resolveFeedConfig({ feed: 'https://example.test/rss', feedMaxItems: bad });
    assert.equal(res.feed?.maxItems, 10, `${bad} falls back to the station default`);
    assert.equal(res.warnings.length, 1, `${bad} warns`);
  }

  // An absent count is not a broken one.
  assert.deepEqual(resolveFeedConfig({ feed: 'https://example.test/rss' }).warnings, []);
});

test('news ships no tool.mjs — it takes the generic path like everything else', async () => {
  const tpl = await readTemplate('news');
  assert.ok(tpl, 'the news template exists');
  assert.equal(tpl.toolPath, null, 'a second copy of the feed fetch must not come back');
});

// tool.mjs frontmatter forwarding (#1526) and prompt-only skills.
const configTool = caps.find(cap => cap.kind === 'config-tool');
const briefOnly = caps.find(cap => cap.kind === 'brief-only');

assert.ok(configTool, 'custom skill with tool.mjs loaded');
assert.ok(briefOnly, 'prompt-only skill loaded');

test('a non-News custom tool is named and receives all frontmatter as config', async () => {
  assert.equal(configTool.toolName, 'skill_config_tool');
  assert.equal(typeof configTool.toolFn, 'function');
  assert.deepEqual(configTool.config, toolConfig);

  const tools = buildSegmentTools({ time: {} }, {}, caps);
  assert.ok(tools['skill_config_tool'], 'custom tool is registered in the segment tool set');

  const result = await tools['skill_config_tool'].execute({});
  assert.deepEqual(result, { receivedConfig: toolConfig });
});

test('a skill with no tool.mjs and no feed: stays prompt-only', () => {
  assert.deepEqual(briefOnly.config, {
    name: 'brief-only',
    label: 'Brief only',
    editorialNote: 'nothing to fetch',
  });
  assert.equal(briefOnly.toolFn, undefined);
  assert.equal(briefOnly.toolName, undefined);

  const tools = buildSegmentTools({ time: {} }, {}, [briefOnly]);
  assert.equal(tools.skill_brief_only, undefined);
  assert.deepEqual(Object.keys(tools), []);

  // It is still OFFERED the feed knobs: the edit sheet is where an operator
  // sets the first feed, so a form that appears only once a value exists is a
  // form nobody can use to create one.
  assert.deepEqual(briefOnly.configFields.map((f: any) => f.key), ['feed', 'feedMaxItems', 'feedMaxAgeDays', 'feed2', 'feed3']);
});

// ---------------------------------------------------------------------------
// Item age and further feeds (fork: a Google News search ignored its own
// `when:7d` on a long query, 47 of 65 items were older, and an old event could
// air as upcoming; one local feed alone was too thin).
// ---------------------------------------------------------------------------

test('feedMaxAgeDays drops stale items before the cap, keeps undated ones, and hands the date on', async () => {
  const tool = makeFeedTool('dated', { url: feedUrl('/dated'), maxItems: 3, maxAgeDays: 7 });
  const result: any = await tool({}, {});
  // The cap of 3 counts only what survives the age filter.
  assert.deepEqual(result.headlines.map((h: any) => h.title), ["Tonight's talk", 'Undated notice', 'Film festival']);
  assert.match(result.headlines[0].published, /^\d{4}-\d{2}-\d{2}$/, 'a dated item carries its day');
  assert.equal('published' in result.headlines[1], false, 'an undated item carries no date key');
});

test('without feedMaxAgeDays every item is offered', async () => {
  const tool = makeFeedTool('dated-all', { url: feedUrl('/dated'), maxItems: 10 });
  const result: any = await tool({}, {});
  assert.equal(result.headlines.length, 5);
});

test('a skill with none of the new keys still hands the DJ each item\'s day', async () => {
  const data: any = await fetchSegmentData(capOf('plain-dated'), { time: {} }, {});
  const byTitle = new Map(data.headlines.map((h: any) => [h.title, h]));
  assert.match((byTitle.get("Tonight's talk") as any).published, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal('published' in (byTitle.get('Undated notice') as any), false, 'only a dated item carries the key');
});

test('feedMaxAgeDays holds on merged feeds, on every feed of them', async () => {
  const data: any = await fetchSegmentData(capOf('merged-age'), { time: {} }, {});
  assert.deepEqual(data.headlines?.map((h: any) => h.title), ["Tonight's talk", 'Market day', 'Undated notice', 'Film festival']);
});

test('a tighter window keeps only what is inside it, plus the undated item', async () => {
  const tool = makeFeedTool('dated-two', { url: feedUrl('/dated'), maxItems: 10, maxAgeDays: 2 });
  const result: any = await tool({}, {});
  assert.deepEqual(result.headlines.map((h: any) => h.title), ["Tonight's talk", 'Undated notice']);
});

test('a fire offers at most feedMaxItems in total, and the next moves on', async () => {
  const tool = makeFeedTool('merged-cap', { url: feedUrl('/other'), maxItems: 3, extraUrls: { feed2: feedUrl('/local') } });
  const state = {};
  const first: any = await tool({}, state);
  assert.deepEqual(first.headlines.map((h: any) => h.title), ['Story 1', 'Local 1', 'Story 2']);
  const second: any = await tool({}, state);
  assert.deepEqual(second.headlines.map((h: any) => h.title), ['Story 3', 'Local 2']);
});

test('a low feedMaxItems still reaches every feed, a fire at a time', async () => {
  const tool = makeFeedTool('low-cap', { url: feedUrl('/other'), maxItems: 1, extraUrls: { feed2: feedUrl('/local') } });
  const state = {};
  const first: any = await tool({}, state);
  assert.deepEqual(first.headlines.map((h: any) => h.title), ['Story 1']);
  const second: any = await tool({}, state);
  assert.deepEqual(second.headlines.map((h: any) => h.title), ['Local 1'], 'feed2 is reached, not reported as aired');
  const third: any = await tool({}, state);
  assert.equal(third.available, false);

  const three = makeFeedTool('low-cap-three', { url: feedUrl('/other'), maxItems: 2, extraUrls: { feed2: feedUrl('/local'), feed3: feedUrl('/atom') } });
  const threeState = {};
  const offered: string[] = [];
  for (let fire = 0; fire < 3; fire++) {
    const result: any = await three({}, threeState);
    offered.push(...result.headlines.map((h: any) => h.title));
  }
  assert.deepEqual(offered, ['Story 1', 'Local 1', 'Atom 1', 'Story 2', 'Atom 2'], 'feed3 is reached too');
});

test('three full feeds never outrun the burn-on-read memory', async () => {
  const tool = makeFeedTool('three-full', {
    url: feedUrl('/many/One'),
    maxItems: 50,
    extraUrls: { feed2: feedUrl('/many/Two'), feed3: feedUrl('/many/Three') },
  });
  const state = {};
  const offered: string[] = [];
  for (let fire = 0; fire < 40; fire++) {
    const result: any = await tool({}, state);
    offered.push(...(result.headlines || []).map((h: any) => h.title));
  }
  assert.equal(new Set(offered).size, offered.length, 'no headline comes back after the seen set is trimmed');
  for (const name of ['One', 'Two', 'Three']) assert.ok(offered.includes(`${name} 1`), `${name} is offered`);
});

test("an item's day is the station's, not UTC's", async () => {
  try {
    setStationTimezone('Europe/Athens');
    const athens: any = await makeFeedTool('late-athens', { url: feedUrl('/late'), maxItems: 5 })({}, {});
    assert.equal(athens.headlines[0].published, '2026-10-31');
    setStationTimezone('UTC');
    const utc: any = await makeFeedTool('late-utc', { url: feedUrl('/late'), maxItems: 5 })({}, {});
    assert.equal(utc.headlines[0].published, '2026-10-30');
  } finally {
    setStationTimezone('');
  }
});

test('a date-only item keeps its calendar day in every station zone', async () => {
  const days: Record<string, string> = {};
  try {
    for (const zone of ['Pacific/Honolulu', 'America/New_York', 'UTC', 'Pacific/Auckland']) {
      setStationTimezone(zone);
      const result: any = await makeFeedTool(`date-only-${zone}`, { url: feedUrl('/dateonly'), maxItems: 5 })({}, {});
      const day = (title: string) => result.headlines.find((h: any) => h.title === title).published;
      assert.equal(day('Dublin Core day'), '2026-10-30', zone);
      assert.equal(day('RSS day'), '2026-10-30', zone);
      days[zone] = day('Midnight moment');
    }
  } finally {
    setStationTimezone('');
  }
  assert.deepEqual(days, {
    'Pacific/Honolulu': '2026-10-29',
    'America/New_York': '2026-10-29',
    UTC: '2026-10-30',
    'Pacific/Auckland': '2026-10-30',
  }, 'a stamp with a clock is still a moment, placed on the station\'s calendar');
});

test('a date-only stamp that names a zone keeps its day, wherever the process runs', async () => {
  const processZone = process.env.TZ;
  try {
    setStationTimezone('America/New_York');
    for (const tz of ['America/New_York', 'Asia/Tokyo', 'UTC']) {
      process.env.TZ = tz;
      // Seven items, and a fire offers six at most.
      const tool = makeFeedTool(`zoned-${tz}`, { url: feedUrl('/dateonly-zoned'), maxItems: 10 });
      const state = {};
      const first: any = await tool({}, state);
      const second: any = await tool({}, state);
      const headlines = [...first.headlines, ...second.headlines];
      const day = (title: string) => headlines.find((h: any) => h.title === title).published;
      for (const title of ['GMT day', 'UTC day', 'EST day', 'Z day', 'Lower z day', 'Spaced GMT day']) {
        assert.equal(day(title), '2026-10-30', `${title} with the process in ${tz}`);
      }
      assert.equal(day('Clock and zone'), '2026-10-29', `a stamp with a clock is still a moment, with the process in ${tz}`);
    }
  } finally {
    if (processZone === undefined) delete process.env.TZ;
    else process.env.TZ = processZone;
    setStationTimezone('');
  }
});

test('a heavily padded date keeps its day and returns quickly', async () => {
  const started = performance.now();
  const result: any = await makeFeedTool('padded', { url: feedUrl('/padded'), maxItems: 5 })({}, {});
  const elapsedMs = performance.now() - started;
  assert.deepEqual(result.headlines.map((h: any) => [h.title, h.published]), [
    ['Padded day', '2026-10-30'],
    ['Padded zone', '2026-10-30'],
    ['Padded both', '2026-10-30'],
  ]);
  // Each pattern over this text must be linear. The tool deadline can't interrupt
  // a regex, which holds the whole event loop for as long as it runs.
  assert.ok(elapsedMs < 2000, `took ${Math.round(elapsedMs)} ms`);
});

test('further feeds merge round-robin, a repeated headline appears once', async () => {
  const tool = makeFeedTool('merged', { url: feedUrl('/other'), maxItems: 10, extraUrls: { feed2: feedUrl('/local') } });
  const result: any = await tool({}, {});
  assert.deepEqual(result.headlines.map((h: any) => h.title), ['Story 1', 'Local 1', 'Story 2', 'Story 3', 'Local 2']);
});

test('one failing feed is skipped while another answers, and is reported once until it recovers', async () => {
  const warnings: string[] = [];
  const some = makeFeedTool('half', { url: feedUrl('/boom'), maxItems: 10, extraUrls: { feed2: feedUrl('/local') } }, m => warnings.push(m));
  const ok: any = await some({}, {});
  assert.deepEqual(ok.headlines.map((h: any) => h.title), ['Local 1', 'Story 2', 'Local 2']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /127\.0\.0\.1:\d+\/boom failed and was skipped.*HTTP 500/);
  await some({}, {});
  assert.equal(warnings.length, 1, 'the same failure is not repeated on every fire');
});

test('a failed feed is reported again only after it has recovered', async () => {
  const warnings: string[] = [];
  const tool = makeFeedTool('flaky', { url: feedUrl('/other'), maxItems: 10, extraUrls: { feed2: feedUrl('/flaky') } }, m => warnings.push(m));
  try {
    flakyDown = true;
    await tool({}, {});
    await tool({}, {});
    assert.equal(warnings.length, 1, 'down: reported once');
    flakyDown = false;
    await tool({}, {});
    assert.equal(warnings.length, 1, 'recovering is not itself a warning');
    flakyDown = true;
    await tool({}, {});
    assert.equal(warnings.length, 2, 'down again after a recovery: reported again');
  } finally {
    flakyDown = false;
  }
});

for (const path of ['/html', '/plain']) {
  test(`a further feed that answers 200 with ${path.slice(1)} is reported once, like a failed one`, async () => {
    const warnings: string[] = [];
    const tool = makeFeedTool(`not-a-feed-${path}`, { url: feedUrl('/other'), maxItems: 10, extraUrls: { feed2: feedUrl(path) } }, m => warnings.push(m));
    const result: any = await tool({}, {});
    assert.deepEqual(result.headlines.map((h: any) => h.title), ['Story 1', 'Story 2', 'Story 3'], 'the healthy feed still answers');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], new RegExp(`${path} failed and was skipped.*HTTP 200, but not a feed`));
    await tool({}, {});
    assert.equal(warnings.length, 1, 'the same answer is not repeated on every fire');
  });
}

test('a real feed with nothing in it is not reported, in any dialect', async () => {
  const warnings: string[] = [];
  for (const path of ['/empty', '/empty-atom', '/empty-rdf']) {
    await makeFeedTool(`empty-${path}`, { url: feedUrl('/other'), maxItems: 10, extraUrls: { feed2: feedUrl(path) } }, m => warnings.push(m))({}, {});
  }
  assert.deepEqual(warnings, []);
});

test('a non-feed behind an empty feed is the fetch error, by key', async () => {
  const tool = makeFeedTool('non-feed-alone', { url: feedUrl('/empty'), maxItems: 10, extraUrls: { feed2: feedUrl('/html') } });
  await assert.rejects(() => tool({}, {}), /^Error: feed2: HTTP 200, but not a feed$/);
});

test('a single feed that is not a feed stays the no-items answer it always was', async () => {
  const result: any = await makeFeedTool('lone-html', { url: feedUrl('/html'), maxItems: 10 })({}, {});
  assert.deepEqual(result, { available: false, reason: 'the feed has no items' });
});

test('a failing feed is the answer when the feeds that answered have none', async () => {
  const tool = makeFeedTool('hidden', { url: feedUrl('/boom'), maxItems: 10, extraUrls: { feed2: feedUrl('/empty') } });
  await assert.rejects(() => tool({}, {}), /HTTP 500/, 'not { available: false, reason: "the feed has no items" }');
});

test('all feeds failing is the fetch error', async () => {
  const none = makeFeedTool('none', { url: feedUrl('/boom'), maxItems: 10, extraUrls: { feed2: feedUrl('/boom') } });
  await assert.rejects(() => none({}, {}), /HTTP 500/);
});

test('resolveFeedConfig reads the age cap and further feeds, warning on bad values', () => {
  const ok = resolveFeedConfig({ feed: 'https://a.test/rss', feed2: 'https://b.test/rss', feed3: 'https://a.test/rss', feedMaxAgeDays: '7' });
  assert.deepEqual(ok.feed, { url: 'https://a.test/rss', maxItems: 10, extraUrls: { feed2: 'https://b.test/rss' }, maxAgeDays: 7 });
  assert.deepEqual(ok.warnings, []);

  const bad = resolveFeedConfig({ feed: 'https://a.test/rss', feed2: 'ftp://b.test/x', feedMaxAgeDays: '0' });
  assert.deepEqual(bad.feed, { url: 'https://a.test/rss', maxItems: 10 }, 'bad extras and age fall back to the old shape');
  assert.equal(bad.warnings.length, 2);
  assert.match(bad.warnings.join(' '), /feed2: .* skipped/);
  assert.match(bad.warnings.join(' '), /feedMaxAgeDays: .* no age limit/);

  const keyed = resolveFeedConfig({ feed: 'https://a.test/rss', feed2: 'ftp://b.test/x', feed3: 'https://c.test/rss' });
  assert.deepEqual(keyed.feed?.extraUrls, { feed3: 'https://c.test/rss' }, 'a feed keeps its own key when the one before it is skipped');

  const orphan = resolveFeedConfig({ feed2: 'https://b.test/rss' });
  assert.equal(orphan.feed, null, 'a further feed without a first one is no feed');
  assert.match(orphan.warnings[0], /feed2: set, but "feed" is empty/);
});

for (const { kind, path, case: how } of BAD_FEEDS) {
  test(`a further feed that ${how} is skipped inside the tool wrapper, and only what was delivered is burned`, async () => {
    const state: any = {};
    const data: any = await fetchSegmentData(capOf(kind), { time: {} }, state);
    assert.deepEqual(data.headlines?.map((h: any) => h.title), ['Story 1', 'Story 2', 'Story 3', 'Story 4', 'Story 5', 'Story 6'],
      `the healthy feed reaches the DJ, not ${JSON.stringify(data)}`);
    assert.deepEqual([...state.feedSeen.get(kind)], data.headlines.map((h: any) => hashHeadline(h.title)),
      'the burn-on-read memory holds exactly what the DJ received');
    const warnings = logged.filter(l => l.includes(`"${kind}"`) && l.includes(path));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /failed and was skipped.*no answer within 0\.3s/);
  });
}

test('feed keys a tool.mjs leaves unread are warned about, and a declared key is not', () => {
  const warned = (kind: string) => logged.filter(l => l.startsWith('warn:') && l.includes(`"${kind}"`));
  assert.equal(warned('own-tool-extras').length, 1);
  assert.match(warned('own-tool-extras')[0], /feedMaxAgeDays, feed2: set, but this skill's own tool\.mjs/);
  assert.deepEqual(warned('own-tool-reads'), [], 'the tool declares what it reads');
  assert.deepEqual(warned('own-tool'), [], 'a tool.mjs reading feed: for itself is the documented shape');
});

test('a merged fetch error names the feed by key, with no path token or query', async () => {
  const cap = capOf('token-alone');
  const data: any = await fetchSegmentData(cap, { time: {} }, {});
  assert.equal(data.error, 'feed2: News feed HTTP 500');
  // The agent's tool result is the path that hands this to the model.
  const viaTool: any = await buildSegmentTools({ time: {} }, {}, [cap])[cap.toolName].execute({});
  assert.equal(viaTool.error, 'feed2: News feed HTTP 500');
});

test('a skipped feed keeps its host and path in the log, never its query', async () => {
  const data: any = await fetchSegmentData(capOf('token-beside'), { time: {} }, {});
  assert.ok(data.headlines?.length, 'the first feed answers');
  assert.equal(JSON.stringify(data).includes('secret'), false);
  const line = logged.find(l => l.includes('"token-beside"'));
  assert.ok(line?.includes(TOKEN_PATH), `the log names the feed: ${line}`);
  assert.equal(line?.includes('querysecret'), false, line);
});

test('credentials in a feed URL reach neither the error nor the log', async () => {
  const alone: any = await fetchSegmentData(capOf('credentials-alone'), { time: {} }, {});
  assert.match(alone.error, /^feed2: /);
  assert.equal(String(alone.error).includes('hunter2'), false, alone.error);

  const single: any = await fetchSegmentData(capOf('credentials-single'), { time: {} }, {});
  assert.ok(single.error, 'a single feed fails the same way');
  assert.equal(String(single.error).includes('hunter2'), false, single.error);

  await fetchSegmentData(capOf('credentials-beside'), { time: {} }, {});
  const line = logged.find(l => l.includes('"credentials-beside"'));
  assert.ok(line, 'the failure is logged');
  assert.equal(line?.includes('hunter2'), false, line);
});

test('the merge deadline leaves the 8 s tool wrapper time to hand back what answered', () => {
  // segment-tools.ts wraps a skill's fetch in withTimeout(p, 8000), which does
  // not cancel: a merge still waiting past it loses every feed that answered.
  assert.equal(MERGED_FEED_DEADLINE_MS, 6_000);
  assert.ok(MERGED_FEED_DEADLINE_MS < 8_000);
});

test('every feed hanging is the fetch error inside the tool wrapper, and burns nothing', async () => {
  const state: any = {};
  const data: any = await fetchSegmentData(capOf('all-hung'), { time: {} }, state);
  assert.equal(data.error, 'feed: no answer within 0.3s; feed2: no answer within 0.3s');
  assert.equal(state.feedSeen.get('all-hung').size, 0);
});

test('a failure behind an empty feed names every feed that failed, through to the stand-down reason', async () => {
  const cap = capOf('two-down');
  const data: any = await fetchSegmentData(cap, { time: {} }, {});
  assert.equal(data.error, 'feed2: News feed HTTP 500; feed3: News feed HTTP 500');
  const reason = String(standDownReason(cap, data));
  assert.ok(reason.includes('feed2:') && reason.includes('feed3:'), reason);
  assert.equal(reason.includes(LONG_PATH), false, reason);
});
