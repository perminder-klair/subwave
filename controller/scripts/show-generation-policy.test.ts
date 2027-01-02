// A Sub/Show's episode is the AI's own work, so writing one unasked stands
// behind the station's gates (broadcast/show-generation-policy.ts). A closed
// gate spends nothing and records no failure, and an operator's press ignores it.
//
// Run: npm test -- show-generation-policy
import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import type { GeneratedShowSnapshot } from '../src/broadcast/show-preparation.js';

const root = createTempDir(join(tmpdir(), 'subwave-generation-policy-'));
process.env.STATE_DIR = root;
const settings = await import('../src/settings.js');
const listeners = await import('../src/broadcast/listeners.js');
const mode = await import('../src/broadcast/station-mode.js');
const { addDailyUsage } = await import('../src/llm/internal/telemetry/budget.js');
const { automaticGenerationAllowed, nextGenerationAttemptAt } = await import('../src/broadcast/show-generation-policy.js');
const { ShowPlanningError } = await import('../src/broadcast/show-planning-policy.js');
const { createShowPreparation, prepareUpcomingGeneratedShows, showPreparation } = await import('../src/broadcast/show-preparation.js');
const { showSchema } = await import('../src/schemas/show.js');
const { zonedParts } = await import('../src/time.js');
await settings.load();
after(() => removeTempDir(root));
afterEach(async () => {
  listeners.setStreamIdle(false);
  await mode.setStationMode('auto', { reason: 'operator' } as never);
  await settings.update({ llm: { dailyTokenCap: 0 } } as never);
});

const capReached = async () => {
  await settings.update({ llm: { dailyTokenCap: 1000 } } as never);
  addDailyUsage(5000);
};

test('the token cap, a frozen programme and Manual each close the gate', async () => {
  assert.equal(automaticGenerationAllowed(), true);
  listeners.setStreamIdle(true);
  assert.equal(automaticGenerationAllowed(), false);
  listeners.setStreamIdle(false);
  await mode.setStationMode('manual', { reason: 'operator' } as never);
  assert.equal(automaticGenerationAllowed(), false);
  await mode.setStationMode('auto', { reason: 'operator' } as never);
  await capReached();
  assert.equal(automaticGenerationAllowed(), false);
});

const HOUR = 3_600_000;
const start = Date.now() + 10 * HOUR;
function owner(name: string, gate: { open: boolean }) {
  let calls = 0;
  const snapshot = { occurrence: { id: `scheduled:s_x:${start}`, showId: 's_x', source: 'scheduled', startsAt: start, endsAt: start + HOUR },
    template: 'dj-choice', configuration: 'first', planningPrompt: '', minimumCoverage: null,
    cast: { hostPersonaId: 'p_host', guestPersonaIds: [] }, show: { id: 's_x' } } as GeneratedShowSnapshot;
  const plans = createShowPreparation({
    file: join(root, `${name}.json`), snapshot: () => null, execute: async () => null, source: async () => null,
    generatedSnapshot: () => snapshot, scheduledGeneratedSnapshot: () => snapshot, isScheduledOccurrenceCurrent: () => true,
    mayGenerate: () => gate.open,
    generate: async () => ({ name: `Episode ${++calls}`, topic: 'A brief.', genres: ['Folk'], moods: [], eras: [], energies: [], filtersStrict: true, rationale: '' }) as never,
    diagnose: async () => ({ strict: true, artists: 100, library: { indexed: 100, matchingFilters: 100, afterExclusions: 100, effective: 100 }, playlist: null, warnings: [] }),
  });
  return { snapshot, plans, calls: () => calls,
    prepare: () => plans.ensureGenerated({ context: { at: new Date(start).toISOString() } as never, source: 'scheduled' }) };
}

test('a closed gate buys nothing and records no failure; opening it writes the episode', async () => {
  const gate = { open: false };
  const o = owner('closed', gate);
  assert.equal(await o.prepare(), null);
  assert.equal(o.calls(), 0);
  assert.deepEqual(await o.plans.generatedRecords(), []);
  gate.open = true;
  assert.equal((await o.prepare())?.kind, 'ready');
});

test('an accepted plan outlives a closed gate, an outdated one until it opens, and Regenerate ignores it', async () => {
  const gate = { open: true };
  const o = owner('accepted', gate);
  await o.prepare();
  gate.open = false;
  o.snapshot.configuration = 'edited';
  const kept = await o.prepare();
  assert.equal(kept?.kind === 'ready' && kept.plan.name, 'Episode 1');
  assert.equal(o.calls(), 1);
  const pressed = await o.plans.regenerateGenerated(o.snapshot.occurrence.id);
  assert.equal(pressed?.kind === 'ready' && pressed.plan.name, 'Episode 2');
});

test('the station\'s own sweep asks the gate', async () => {
  const station = settings.get();
  station.shows = [{ ...showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null }).parse({
    name: 'Generated', personaId: station.personas[0].id, generation: { mode: 'generated', template: 'dj-choice' } }), id: 's_gen' }] as never;
  const at = zonedParts(new Date(Date.now() + 5 * HOUR));
  station.schedule[at.dow][at.hour] = 's_gen';
  await capReached();
  assert.equal(await prepareUpcomingGeneratedShows(), 1);
  assert.deepEqual(await showPreparation.generatedRecords(), [], 'over the cap, no episode was even tried');
  await settings.update({ llm: { dailyTokenCap: 0 } } as never);
  await prepareUpcomingGeneratedShows();
  const [tried] = await showPreparation.generatedRecords();
  assert.equal(tried?.kind, 'failed', 'with the gate open it is tried, and fails here for want of a model');
});

test('an episode with no plan yet airs with the cast its plan will name, never the placeholder', async () => {
  const station = settings.get();
  const [template] = station.personas;
  station.personas = ['p_placeholder', 'p_drawn'].map(id => ({ ...template, id, name: id }));
  station.subShows = { ...station.subShows, eligibleHostPersonaIds: ['p_drawn'] };
  station.shows = [{ ...showSchema({ personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null }).parse({
    name: 'Random host', personaId: 'p_placeholder',
    generation: { mode: 'generated', template: 'dj-choice', hostMode: 'random', guestMode: 'none' } }), id: 's_random' }] as never;
  for (const day of Object.values(station.schedule) as (string | null)[][]) day.fill('s_random');
  await capReached();
  await showPreparation.ensureGenerated({ context: { at: new Date().toISOString() } as never });
  assert.equal((await showPreparation.generatedRecords()).some(r => r.occurrence.showId === 's_random'), false);
  assert.equal(settings.resolveActiveShow()?.persona?.id, 'p_drawn');
  await settings.update({ llm: { dailyTokenCap: 0 } } as never);
  const record = await showPreparation.ensureGenerated({ context: { at: new Date().toISOString() } as never });
  assert.equal(record?.hostPersonaId, 'p_drawn', 'and the record agrees');
});

test('an outage is asked about again, further apart and as the episode starts; a verdict on the setup is final', () => {
  const now = 1_000_000_000_000;
  const next = (attempts: number, error: unknown = new Error('model down'), startsAt = now + 40 * HOUR) =>
    nextGenerationAttemptAt({ error, attempts, now, startsAt });
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(n => (next(n)! - now) / 60_000), [1, 60, 120, 240, 360, 360]);
  assert.equal(next(3, undefined, now + 30 * 60_000), now + 30 * 60_000, 'never later than the airing');
  assert.equal(next(3, undefined, now - HOUR), now + 2 * HOUR, 'already airing: the plain wait');
  for (const code of ['persona-readiness', 'library-fit', 'library-coverage'] as const) {
    assert.equal(next(2, new ShowPlanningError(code, 'no')), null);
  }
  assert.equal(next(2, new ShowPlanningError('library-unavailable', 'down')), now + HOUR);
});
