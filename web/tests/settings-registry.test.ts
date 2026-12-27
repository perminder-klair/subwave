import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cardAnchor } from '../components/admin/ui';
import { ADVANCED_CARDS, SETTINGS_INDEX, type SectionId } from '../components/admin/settings/registry';

// An Advanced anchor that no searchable card carries is dead: a search result
// can never open the disclosure for it. 'next-track-picker' sat under the LLM
// section for a whole PR after its card moved to Music selection.
test('every Advanced anchor names a searchable card in its own section', () => {
  for (const [section, anchors] of Object.entries(ADVANCED_CARDS) as [SectionId, readonly string[]][]) {
    const cards = new Set(SETTINGS_INDEX.filter(e => e.section === section).map(e => cardAnchor(e.card)));
    for (const anchor of anchors) {
      assert.ok(cards.has(anchor), `${section}: Advanced anchor "${anchor}" has no SETTINGS_INDEX card`);
    }
  }
});

// The dirs it names left the library, so "orphan" and "quarantine" are the only
// words an operator has for this card.
test('the orphan stems card is findable by what it does', () => {
  const entry = SETTINGS_INDEX.find(e => e.card === 'Orphan stems cleanup');
  assert.ok(entry, 'no SETTINGS_INDEX entry');
  assert.equal(entry.section, 'stems');
  const words = `${entry.label} ${entry.keywords}`.toLowerCase();
  for (const word of ['orphan', 'quarantine', 'purge']) assert.ok(words.includes(word), word);
});

// A search result jumps to its card's anchor, so a card the section no longer
// renders under that title is a dead result. The Stems section's cards: the
// one SettingsPanel renders ('Stems') and the orphan purge's own panel.
test('every Stems search entry names a card the Stems section renders', () => {
  const sources = ['settings/StemMixesCard.tsx', 'StemCacheCleanupPanel.tsx', 'OrphanStemsPanel.tsx']
    .map(f => readFileSync(new URL(`../components/admin/${f}`, import.meta.url), 'utf8')).join('\n');
  // A title is a string, or picked between strings inside braces.
  const titles = new Set([...sources.matchAll(/<Card\s+title=(?:"([^"]+)"|\{([^}]+)\})/g)]
    .flatMap(m => (m[1] ? [m[1]] : [...(m[2] ?? '').matchAll(/'([^']+)'/g)].map(t => t[1]))));
  for (const entry of SETTINGS_INDEX.filter(e => e.section === 'stems')) {
    assert.ok(titles.has(entry.card), `"${entry.label}" names card "${entry.card}", which the Stems section does not render`);
  }
  assert.ok(SETTINGS_INDEX.some(e => e.section === 'stems' && e.label === 'Pair-aware transitions'));
});
