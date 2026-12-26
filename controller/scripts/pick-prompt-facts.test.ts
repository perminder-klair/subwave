// What the selection prompts state as fact, held against the code that makes
// it true: the live mood vocabulary, the pool's source tags, and when a request
// answer may carry a null id. Prompt text drifts silently otherwise.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { z } from 'zod';
import * as settings from '../src/settings.js';
import { instruction } from '../src/llm/internal/prompts/instructions.js';
import { requestMatchSchema, requestMatcherSystem } from '../src/llm/internal/prompts/request.js';
import { requestSchema } from '../src/broadcast/dj-agent/schemas.js';
import { buildPickerTools } from '../src/llm/internal/tools/picker/index.js';

const moodTool = () => String((buildPickerTools().tools.tracksByMood as { description?: string }).description);
const fieldText = (schema: z.ZodType) => JSON.stringify(z.toJSONSchema(schema, { io: 'input' }));
const mapped = () => [...requestMatcherSystem(null).matchAll(/^- .+ → (.+)$/gm)].map((m) => m[1]);
const exampleMoods = () => [...requestMatcherSystem(null).matchAll(/"mood":"([^"]+)"/g)].map((m) => m[1]);

test('the default station is offered every shipped mood, and each vibe maps to one it has', () => {
  const vocab = settings.moodVocab();
  assert.ok(moodTool().includes(vocab.join(', ')));
  assert.ok(fieldText(requestMatchSchema()).includes(vocab.join('|')));
  assert.equal(mapped().length, 18, 'every vibe line is there');
  for (const mood of [...mapped(), ...exampleMoods()]) assert.ok(vocab.includes(mood), `"${mood}" is one mood the station has`);
  assert.match(requestMatcherSystem(null), /late-night drive → driving/);
  assert.match(requestMatcherSystem(null), /pumped up, hype, high energy → energetic/);
});

test('an edited vocabulary reaches the mood tool and the request matcher', async () => {
  await settings.load();
  await settings.update({
    moods: [{ name: 'reflective', clapPrompt: '' }, { name: 'hypnotic', clapPrompt: '' }],
    moodSchedule: Object.fromEntries(Object.keys(settings.get().moodSchedule).map((k) => [k, 'hypnotic'])),
    festivals: settings.get().festivals.map((f) => ({ ...f, mood: 'hypnotic' })),
    weatherMoods: Object.fromEntries(Object.keys(settings.get().weatherMoods).map((k) => [k, ''])),
  });
  assert.deepEqual(settings.moodVocab(), ['reflective', 'hypnotic']);
  assert.match(moodTool(), /mood tags: reflective, hypnotic\./);
  assert.ok(fieldText(requestMatchSchema()).includes('one of reflective|hypnotic — or null'));
  assert.ok(mapped().length > 0 && mapped().every((m) => m === 'reflective'), 'a retired mood is never the answer');
  assert.ok(exampleMoods().every((m) => m === 'reflective'), 'nor taught by a worked example');
});

test('every source the pool sends is explained to the pool picker', () => {
  const src = readFileSync(new URL('../src/music/picker.ts', import.meta.url), 'utf8');
  const sent = new Set([...src.matchAll(/\badd\(\s*'([a-z-]+)'/g)].map((m) => m[1]));
  assert.ok(sent.size >= 12, `found the pool's sources (${[...sent].join(', ')})`);
  const legend = instruction('pool-picker', 'source-tags');
  for (const tag of sent) assert.match(legend, new RegExp(`(^- |/ )${tag}(?= /|:)`, 'm'), `"${tag}" is in the legend`);
});

test('a named miss may answer kind "track" with a null id, as the request prompt asks', () => {
  assert.match(instruction('request', 'frame', { ackFields: 'x' }), /return kind: "track" with id: null/);
  const text = fieldText(requestSchema());
  assert.doesNotMatch(text, /Null ONLY when kind/);
  assert.match(text, /or when kind is .{1,3}track.{1,3} and your lookups found no match/);
});
