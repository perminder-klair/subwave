import assert from 'node:assert/strict';
import test from 'node:test';
import { dashLayoutSchema, type DashLayout, type DashWidgetSize } from '../../../lib/schemas.generated';
import {
  addWidget, DEFAULT_LAYOUT, moveWidget, placed, removeWidget, resizeWidget, rowSlots, sameLayout, type WidgetSpec,
} from './layout';

const spec = (id: string, sizes: DashWidgetSize[] = ['small', 'medium', 'large', 'full'], size = sizes[0]!): WidgetSpec => ({ id, sizes, size });
const SPECS = ['a', 'b', 'c'].map(id => spec(id));
const layout = (...sizes: DashWidgetSize[]): DashLayout => ({
  widgets: sizes.map((size, i) => ({ id: 'abcdefgh'[i]!, size })), phone: null,
});
const order = (l: DashLayout, phone = false) => placed(l, SPECS, phone).map(w => w.id).join('');

/** Each slot's pixels on a page `page` wide, and the row flex-wrap puts it in. */
function drawn(l: DashLayout, page: number, opts = {}) {
  let row = 0;
  let x = 0;
  return rowSlots(l.widgets, opts).map(({ width, grow }) => {
    const m = /^calc\(\(100% - (\d+)px\) \* ([\d.]+)\)$/.exec(width);
    const px = m ? (page - Number(m[1])) * Number(m[2]) : page;
    if (x > 0 && x + 16 + px > page + 0.1) { row += 1; x = 0; }
    x += (x > 0 ? 16 : 0) + px;
    return { row, px: Math.round(px), end: Math.round(x), full: grow > 0 };
  });
}

test('the default is a layout the station takes', () => {
  assert.deepEqual(dashLayoutSchema.parse(DEFAULT_LAYOUT), DEFAULT_LAYOUT);
});

test('a large and a medium fill a row, split 1.45 to 1', () => {
  const [a, b] = drawn(layout('large', 'medium'), 1184);
  assert.deepEqual([a!.px, b!.px, b!.end], [691, 477, 1184]);
});

test('a row with no room for another widget stretches; one with room keeps its gap', () => {
  assert.deepEqual(drawn(layout('medium', 'medium'), 1184).map(s => [s.row, s.px]), [[0, 584], [0, 584]]);
  assert.equal(drawn(layout('small', 'small', 'small'), 1184)[2]!.end, 1184);
  assert.equal(drawn(layout('small', 'medium'), 1184)[1]!.end, 1184);
  // Two thirds, then the gap a third would fill.
  assert.deepEqual(drawn(layout('small', 'small'), 1184).map(s => [s.px, s.full]), [[384, false], [384, false]]);
  // As wide as it would be beside a medium.
  assert.deepEqual(drawn(layout('large'), 1184).map(s => [s.px, s.full]), [[691, false]]);
});

test('the browser wraps the rows where they were dealt', () => {
  const sizes: DashWidgetSize[] = ['small', 'medium', 'large', 'full'];
  for (const a of sizes) for (const b of sizes) for (const c of sizes) for (const d of sizes) for (const tight of [false, true]) {
    const slots = drawn(layout(a, b, c, d), 1003, { tight });
    for (const s of slots) assert.ok(s.end <= 1003, `${a} ${b} ${c} ${d}`);
    // The last slot of every stretched row ends at the page's edge.
    slots.forEach((s, i) => { if (s.full && slots[i + 1]?.row !== s.row) assert.equal(s.end, 1003, `${a} ${b} ${c} ${d}`); });
  }
});

test('a tight page has no thirds, and a phone has one column', () => {
  assert.deepEqual(drawn(layout('small', 'small', 'small'), 800, { tight: true }).map(s => s.row), [0, 0, 1]);
  assert.deepEqual(rowSlots(layout('small', 'large').widgets, { phone: true }).map(s => s.width), ['100%', '100%']);
});

test('a widget this console does not know is not drawn, and stays in the layout', () => {
  const l: DashLayout = { widgets: [{ id: 'a', size: 'small' }, { id: 'newer', size: 'full' }, { id: 'b', size: 'small' }], phone: null };
  assert.equal(order(l), 'ab');
  const moved = moveWidget(l, 'b', 'a', 'before', false);
  assert.equal(order(moved), 'ba');
  assert.ok(moved.widgets.some(w => w.id === 'newer'));
});

test('a width the widget cannot take is drawn at its own', () => {
  assert.deepEqual(placed(layout('small'), [spec('a', ['full'])], false), [{ id: 'a', size: 'full' }]);
});

test('moves land beside their target, and a move to itself is no move', () => {
  const l = layout('small', 'small', 'small');
  assert.equal(order(moveWidget(l, 'a', 'c', 'after', false)), 'bca');
  assert.equal(order(moveWidget(l, 'c', 'a', 'before', false)), 'cab');
  assert.equal(order(moveWidget(l, 'a', 'c', 'before', false)), 'bac');
  assert.ok(sameLayout(moveWidget(l, 'a', 'a', 'after', false), l));
});

test('a phone keeps its own order until it matches the page again', () => {
  const l = layout('small', 'small', 'small');
  const phone = moveWidget(l, 'c', 'a', 'before', true);
  assert.equal(order(phone, true), 'cab');
  assert.equal(order(phone, false), 'abc');
  // The page's own moves leave the phone alone.
  assert.equal(order(moveWidget(phone, 'b', 'a', 'before', false), true), 'cab');
  assert.equal(moveWidget(phone, 'c', 'b', 'after', true).phone, null);
});

test('what is added or removed is so on both', () => {
  const phone = moveWidget(layout('small', 'small'), 'b', 'a', 'before', true);
  const added = addWidget(phone, SPECS[2]!);
  assert.equal(order(added), 'abc');
  assert.equal(order(added, true), 'bac');
  assert.ok(sameLayout(addWidget(added, SPECS[2]!), added));
  const gone = removeWidget(added, 'b');
  assert.equal(order(gone), 'ac');
  assert.equal(order(gone, true), 'ac');
  assert.ok(dashLayoutSchema.safeParse(gone).success);
});

test('a resize changes the one widget', () => {
  assert.deepEqual(resizeWidget(layout('small', 'small'), 'b', 'full').widgets, [{ id: 'a', size: 'small' }, { id: 'b', size: 'full' }]);
});
