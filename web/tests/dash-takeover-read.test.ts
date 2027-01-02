// The Today, Skyline and Takeover cards share one read. Its answer has to fill
// the week and the hosts, or Today stays on its skeleton and Skyline calls every
// hour "Default programming". The route's half: controller/scripts/programme-reads.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchTakeover } from '../components/admin/dash/queries';

const week = Object.fromEntries(Array.from({ length: 7 }, (_, d) => [d, Array(24).fill(d === 1 ? 's_a' : null)]));

test('the takeover read fills the week and names each fixed host', async () => {
  const asked: string[] = [];
  const fetcher = async (path: string) => {
    asked.push(path);
    return Response.json({
      shows: [{ id: 's_a', name: 'Plain', personaId: 'p_1' }, { id: 's_b', name: 'Random host', personaId: '' }],
      personas: [{ id: 'p_1', name: 'Nyx' }],
      schedule: week,
      override: null,
    });
  };
  const data = await fetchTakeover(fetcher as never, new AbortController().signal);
  assert.deepEqual(asked, ['/shows/takeover']);
  assert.deepEqual(data.week, week);
  assert.deepEqual(data.hosts, { s_a: 'Nyx' });
});
