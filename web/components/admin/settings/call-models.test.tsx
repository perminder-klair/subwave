// Per-call model table (CallModelsTable.tsx, call-models.ts). Pinned:
//   - a row is kept as typed: typing past the leg's own model never empties a
//     free-text row (`llama3` → `llama3.1` over a leg on `llama3`);
//   - Save drops the rows that name the leg's own model, and empty rows;
//   - a provider switched in the form flags the table, with a way to clear it;
//   - a row the provider does not list is flagged on its area's heading.
// Run: npm test -- call-models

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { callModelsForSave, setCallModel, setCallModels, unlistedCallModels } from './call-models';
import { CallModelsTable } from './CallModelsTable';

test('typing through the leg\'s own model keeps the row', () => {
  let value: Record<string, string> = {};
  for (const typed of ['l', 'llama', 'llama3', 'llama3.', 'llama3.1']) {
    value = setCallModel(value, 'djAgentPick', typed);
    assert.equal(value.djAgentPick, typed, `after "${typed}"`);
  }
  assert.deepEqual(setCallModel(value, 'djAgentPick', '  '), {}, 'an empty row is cleared');
  assert.deepEqual(setCallModels({ a: 'x' }, ['a', 'b'], 'm'), { a: 'm', b: 'm' });
  assert.deepEqual(setCallModels({ a: 'x', c: 'y' }, ['a', 'b'], ''), { c: 'y' });
});

test('Save drops the rows on the leg\'s own model', () => {
  assert.deepEqual(callModelsForSave({ djAgentPick: 'llama3', generateLink: ' qwen3:8b ', tagLibrary: '' }, 'llama3'), { generateLink: 'qwen3:8b' });
  assert.deepEqual(callModelsForSave({}, 'x'), {});
});

test('rows the provider does not list are named, and none while it lists nothing', () => {
  assert.deepEqual(unlistedCallModels({ djAgentPick: 'gone', generateLink: 'here' }, ['here']), ['djAgentPick']);
  assert.deepEqual(unlistedCallModels({ djAgentPick: 'gone' }, []), []);
});

const render = (props: Partial<Parameters<typeof CallModelsTable>[0]>) => renderToStaticMarkup(createElement(CallModelsTable, {
  leg: 'main', legModel: 'qwen3:8b', models: [], value: {}, onChange: () => {}, on: true, onToggle: () => {},
  provider: 'ollama', savedProvider: 'ollama', ...props,
}));

test('a provider switched in the form flags the table, on or off', () => {
  const value = { djAgentPick: 'claude-sonnet-4-5' };
  assert.doesNotMatch(render({ value }), /role="alert"/, 'the saved provider: no flag');
  for (const on of [true, false]) {
    const html = render({ value, on, provider: 'openrouter', savedProvider: 'anthropic' });
    assert.match(html, /role="alert"/);
    assert.match(html, /picked on anthropic/);
    assert.match(html, /Clear this table/);
  }
  assert.doesNotMatch(render({ value: {}, provider: 'openrouter', savedProvider: 'anthropic' }), /role="alert"/, 'an empty table has nothing to flag');
});

test('an area heading counts the rows its provider does not list', () => {
  const html = render({ value: { djAgentPick: 'gone', djAgentRepick: 'qwen3:8b' }, models: ['qwen3:8b', 'llama3.1:8b'] });
  assert.match(html, /1 not listed/);
  assert.doesNotMatch(render({ value: { djAgentPick: 'gone' }, models: [] }), /not listed/, 'a typed-id provider lists nothing to judge by');
});
