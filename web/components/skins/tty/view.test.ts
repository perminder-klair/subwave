// The console face is drawn by tui into cells, and everything a listener
// presses or types is DOM laid over the rects it reports. So the promises
// pinned here are the screen's text and that each rect lands where its
// drawing is: a key's rect over its label, a picture's rect left blank.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTestApp, type Rect } from 'tui';
import { TTY_THEME } from './term/tuiScreen';
import { bootRest, createTtyMotion, drawTty, type TargetId, type TtyLayout, type TtyModel } from './view';
import { fixtureModel } from './view.fixture';

function render(over: Partial<TtyModel> = {}, columns = 140, rows = 40) {
  let layout!: TtyLayout;
  const motion = createTtyMotion();
  const app = createTestApp({ view: f => { layout = drawTty(f, fixtureModel(over), motion); }, theme: TTY_THEME, columns, rows });
  const screen = app.screen();
  return { app, screen, text: screen.join('\n'), layout };
}

/** Moves a live app on by `ms`, a frame at a time as the painter does. */
const run = (app: { advance: (ms: number) => void }, ms: number) => {
  for (let t = 0; t < ms; t += 16) app.advance(Math.min(16, ms - t));
};
const ids = (l: TtyLayout): TargetId[] => l.targets.map(t => t.id);
const cellsIn = (screen: string[], r: Rect): string =>
  screen.slice(r.y, r.y + r.rows).map(line => line.padEnd(r.x + r.columns).slice(r.x, r.x + r.columns)).join('');

test('the wide face shows the track, the booth, the queue and the keys', () => {
  const { text, layout } = render();
  for (const s of ['SUB/WAVE ▸ NIGHT SHIFT — WITH NOVA', 'TEARDROP', 'MASSIVE ATTACK — MEZZANINE · 1998',
    '[TRIP HOP]', '#BROODING', '2:13', '5:29', 'NOVA ● “That was the long way', 'GLORY BOX — Portishead',
    'wire request — sam', '23:34 ANGEL — MASSIVE ATTACK', 'TUNED ●', 'LIKE 3', 'FULL LOG', '4 LISTENING', 'SIG 42MS']) {
    assert.ok(text.includes(s), `missing ${JSON.stringify(s)}`);
  }
  for (const id of ['focus', 'tune', 'mute', 'like', 'request', 'scope', 'log', 'vol-down', 'vol-up', 'cover'] as const) {
    assert.ok(ids(layout).includes(id), `no ${id} target`);
  }
  assert.ok(layout.theme, 'the theme switcher has a slot');
});

test('each key target sits over its own label', () => {
  const { screen, layout } = render();
  const labels: Partial<Record<TargetId, string>> = {
    tune: 'TUNED ●', mute: 'MUTE', like: 'LIKE 3', request: 'REQUEST', log: 'FULL LOG', 'vol-down': '−', 'vol-up': '+',
  };
  for (const t of layout.targets) {
    const want = labels[t.id];
    if (want) assert.ok(cellsIn(screen, t.rect).includes(want), `${t.id} covers ${JSON.stringify(cellsIn(screen, t.rect))}`);
  }
});

test('the volume slider lies over the meter, between its two keys', () => {
  for (const [cols, rows] of [[160, 50], [56, 56]] as const) {
    const { layout } = render({}, cols, rows);
    const v = layout.volume;
    const at = (id: TargetId) => layout.targets.find(t => t.id === id)!.rect;
    assert.ok(v, `no slider at ${cols} columns`);
    assert.equal(v.y, at('vol-down').y);
    assert.ok(at('vol-down').x < v.x && v.x + v.columns <= at('vol-up').x);
  }
});

test('the pictures get blank rects inside their panes', () => {
  const { screen, layout } = render({ instrument: 'electric' });
  assert.ok(layout.cover && layout.scope);
  assert.equal(cellsIn(screen, layout.cover).trim(), '');
  assert.equal(cellsIn(screen, layout.scope).trim(), '');
  assert.ok(layout.cover.columns >= 10 && layout.cover.rows >= 5);
});

test('the chart instruments are drawn by the view, in the scope rect', () => {
  for (const instrument of ['spectrum', 'scope'] as const) {
    const { screen, layout } = render({ instrument });
    assert.ok(layout.scope);
    assert.notEqual(cellsIn(screen, layout.scope).trim(), '', `${instrument} drew nothing`);
  }
});

test('a phone stacks the panes and drops what does not fit', () => {
  const { text, layout } = render({}, 56, 56);
  assert.ok(text.includes('TEARDROP') && text.includes('BOOTH') && text.includes('UP NEXT'));
  assert.ok(!text.includes('LAST'), 'history needs the room');
  assert.equal(layout.cover, null);
  assert.ok(!ids(layout).includes('log'));
  assert.ok(layout.scope, 'the scope still fits');
  for (const t of layout.targets) assert.ok(t.rect.x + t.rect.columns <= 56, `${t.id} runs off the screen`);
});

test('the request prompt replaces the key bar and leaves its fields blank', () => {
  const open = { open: true, prompt: 'listener@subwave:~$ req', ack: null, sending: false, closed: false };
  const { screen, text, layout } = render({ request: open });
  assert.ok(text.includes('listener@subwave:~$ req'));
  assert.ok(text.includes('--from'));
  assert.ok(!ids(layout).includes('tune'));
  assert.ok(layout.request);
  assert.equal(cellsIn(screen, layout.request.text).trim(), '');
  assert.equal(cellsIn(screen, layout.request.name).trim(), '');

  const acked = render({ request: { ...open, ack: 'request received — the DJ is on it.' } });
  assert.equal(acked.layout.request, null);
  assert.ok(acked.text.includes('request received'));
  assert.ok(ids(acked.layout).includes('req-close'));
});

test('a closed line wraps whole, on a phone too, and the box grows for it', () => {
  const line = 'Requests are closed during Night Shift. They reopen when the show ends.';
  const closed = { open: true, prompt: 'listener@subwave:~$ req', ack: line, sending: false, closed: true };
  const words = line.split(' ');
  for (const columns of [140, 56]) {
    const { screen, layout } = render({ request: closed }, columns, 40);
    const close = layout.targets.find(t => t.id === 'req-close');
    assert.ok(close, 'the box has its close key');
    // The box: from the close key's row to the foot of the screen.
    const box = screen.slice(close.rect.y).join(' ').replace(/[│└┘─\s]+/g, ' ');
    for (const w of words) assert.ok(box.includes(w), `${columns} cols lost ${JSON.stringify(w)}`);
    assert.ok(!box.includes('…'), `${columns} cols cut the line`);
  }
  // An ordinary answer still keeps to one row.
  const sent = render({ request: { ...closed, ack: 'request received — the DJ is on it.', closed: false } }, 56, 40);
  assert.ok(sent.text.includes('request'));
});

test('the boot screen covers everything and takes one press', () => {
  const { text, layout } = render({ boot: true });
  assert.deepEqual(ids(layout), ['boot']);
  assert.ok(text.includes('sub/wave tty — broadcast console'));
  assert.ok(text.includes('press any key to tune in'));
  assert.ok(!text.includes('NOW PLAYING'));
});

test('the boot lines arrive in turn unless the face is calm', () => {
  const early = render({ boot: true, calm: false, t: 0.4 }).text;
  assert.ok(early.includes('broadcast console'));
  assert.ok(!early.includes('press any key'));
});

test('focus mode hands the window to the scene', () => {
  const { text, layout } = render({ focus: true });
  assert.ok(text.includes('CAMPFIRE.ANS'));
  assert.ok(layout.scene && layout.scene.rows > 20);
  assert.equal(layout.scope, null);
  assert.ok(ids(layout).includes('scene-prev') && ids(layout).includes('scene-next'));
  assert.ok(!ids(layout).includes('scope'), 'V is the scope key only in the panes');
});

test('the booth rests on its newest line and scrolls back', () => {
  const booth = Array.from({ length: 30 }, (_, i) => ({ time: '23:00', text: `line ${i}`, kind: 'dj', speaker: 'Nova' }));
  const resting = render({ booth });
  assert.ok(resting.text.includes('line 29'));
  assert.ok(!resting.text.includes('line 0\n') && !/line 0\b/.test(resting.text));
  const region = resting.layout.scrolls.find(s => s.id === 'booth');
  assert.ok(region && region.total > region.rows);
  assert.equal(region.rest, 'end');
  const top = render({ booth, scroll: { booth: 0, history: null } });
  assert.match(top.text, /line 0\b/);
});

test('the first title is just there, and a new one prints in', () => {
  let model = fixtureModel({ calm: false });
  const motion = createTtyMotion();
  const app = createTestApp({ view: f => { drawTty(f, model, motion); }, theme: TTY_THEME, columns: 140, rows: 40, fps: 60 });
  assert.ok(app.screen().join('\n').includes('TEARDROP'));
  model = { ...model, track: { ...model.track, title: 'Unfinished Sympathy' } };
  app.advance(1);
  assert.ok(!app.screen().join('\n').includes('UNFINISHED'), 'nothing yet');
  run(app, 100);
  const part = app.screen().join('\n');
  assert.ok(part.includes('UNFIN') && !part.includes('UNFINISHED SYMPATHY'), 'it prints a few cells at a time');
  run(app, 1000);
  assert.ok(app.screen().join('\n').includes('UNFINISHED SYMPATHY'));
});

test('a calm face never prints in', () => {
  let model = fixtureModel({ calm: true });
  const motion = createTtyMotion();
  const app = createTestApp({ view: f => { drawTty(f, model, motion); }, theme: TTY_THEME, columns: 140, rows: 40, fps: 60 });
  app.screen();
  model = { ...model, track: { ...model.track, title: 'Unfinished Sympathy' } };
  app.advance(1);
  assert.ok(app.screen().join('\n').includes('UNFINISHED SYMPATHY'));
});

test('the progress meter glides forward and jumps back for a new track', () => {
  let model = fixtureModel({ calm: false });
  const motion = createTtyMotion();
  const app = createTestApp({ view: f => { drawTty(f, model, motion); }, theme: TTY_THEME, columns: 140, rows: 40, fps: 60 });
  app.screen();
  run(app, 2000);
  assert.ok(Math.abs(motion.progress.value - 0.4) < 0.01, 'it settles on the ratio');
  model = { ...model, track: { ...model.track, ratio: 0.6 } };
  run(app, 100);
  assert.ok(motion.progress.value > 0.4 && motion.progress.value < 0.6, 'a step forward glides');
  model = { ...model, track: { ...model.track, ratio: 0 } };
  app.advance(16);
  assert.equal(motion.progress.value, 0, 'a new track starts at zero');
});

test('off air says so and the tune key goes quiet', () => {
  const { text, layout } = render({
    offline: true, status: 'off air',
    keys: { ...fixtureModel().keys, tuneLabel: 'off air', tuneDisabled: true, tunePressed: false, tuneName: 'Off air' },
  });
  assert.ok(text.includes('— OFF AIR —'));
  const tune = layout.targets.find(t => t.id === 'tune');
  assert.equal(tune?.disabled, true);
});

test('a hovered key inverts', () => {
  const { app, layout } = render({ hover: 'mute' });
  const mute = layout.targets.find(t => t.id === 'mute')!;
  const label = app.cell(mute.rect.x + 3, mute.rect.y);
  const plain = render().app.cell(mute.rect.x + 3, mute.rect.y);
  assert.notEqual(label.bg, plain.bg);
});

test('a tall banner title never pushes the scope out', () => {
  // A two-line banner, as a long title gets at a stacked, tablet-ish width.
  const tall = (rows: number) => ({ cols: 40, rows, cells: new Uint8Array(40 * rows).fill(15) });
  for (const [columns, rows] of [[100, 50], [100, 40], [56, 56], [140, 40]] as const) {
    const { layout, text } = render({ banner: (_t, _c, maxRows) => tall(maxRows * 2 + 1) }, columns, rows);
    assert.ok(layout.scope, `no scope at ${columns}x${rows}`);
    assert.ok(text.includes('TEARDROP') || text.includes('█'), `no title at ${columns}x${rows}`);
  }
});

test('the boot screen sleeps between blinks, and not one frame of it is missed', () => {
  const at = (t: number) => {
    const model = fixtureModel({ calm: false, boot: true, playing: false, tunedIn: false, t });
    const app = createTestApp({ view: f => { drawTty(f, model, createTtyMotion()); }, theme: TTY_THEME, columns: 120, rows: 40, fps: 60 });
    return app.screen().join('\n');
  };
  assert.equal(bootRest({ boot: true, t: 1 }), 0, 'its lines are still printing');
  assert.equal(bootRest({ boot: false, t: 9 }), 0, 'the face itself never sleeps');
  for (let t = 1.8; t < 9;) {
    const quiet = bootRest({ boot: true, t });
    assert.ok(quiet > 0 && quiet < 0.7, String(quiet));
    assert.equal(at(t), at(t + quiet - 0.01), 'nothing changes while it sleeps');
    assert.notEqual(at(t), at(t + quiet + 0.01), 'it wakes for the change');
    t += quiet + 0.01;
  }
});
