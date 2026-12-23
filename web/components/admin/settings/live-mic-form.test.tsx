// The DJ Behaviour live mic card, hydrated from GET /settings (#2583). A mic the
// station saved on must read back on, at its saved limit, or the next DJ
// Behaviour save posts it off. Turning it on or off takes a mixer restart: the
// save bar warns before the save (RESTART_PATHS) and the banner after it, so the
// section's own note must not promise there is no restart.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DjBehaviourSection } from './DjBehaviourSection';
import { settingsForm } from './form-state';
import { RESTART_PATHS } from './registry';
import type { SettingsData } from './shared';

function renderBehaviour(values: NonNullable<SettingsData['values']>): string {
  return renderToStaticMarkup(createElement(DjBehaviourSection, {
    data: { values, env: {} } as SettingsData, form: settingsForm(values),
    setForm: () => {}, busy: false, saveSettings: async () => true, fieldErrors: {},
  }));
}

test('a saved live mic hydrates on, at its saved limit', () => {
  const form = settingsForm({ mic: { enabled: true, maxSeconds: 240 } } as NonNullable<SettingsData['values']>);
  assert.deepEqual(form.mic, { enabled: true, maxSeconds: '240' });
  const html = renderBehaviour({ mic: { enabled: true, maxSeconds: 240 } } as NonNullable<SettingsData['values']>);
  assert.match(html, /on · up to 4 min a break/);
  assert.match(html, /value="240"/);
});

test('the section note makes no restart promise, and the mic switch warns before a save', () => {
  const html = renderBehaviour({ mic: { enabled: false, maxSeconds: 180 } } as NonNullable<SettingsData['values']>);
  assert.doesNotMatch(html, /no mixer restart/);
  assert.ok(RESTART_PATHS.includes('mic.enabled'));
});

test('the saved-not-on-air banner names the live mic among the mixer settings', () => {
  const panel = readFileSync(fileURLToPath(new URL('../SettingsPanel.tsx', import.meta.url)), 'utf8');
  const banner = panel.slice(panel.indexOf('Saved — not yet on air.'), panel.indexOf('Restart the mixer to apply'));
  for (const name of ['bitrate', 'format', 'crossfade', 'jingle frequency', 'live mic']) {
    assert.ok(banner.includes(name), `banner names ${name}`);
  }
});
