import assert from 'node:assert/strict';
import { test } from 'node:test';
import { winkfoldSeed } from './helpers';
import { AVATAR_TARGET_PX, WINKFOLD_PACKS } from './constants';

test('the first Generate press seeds with the name alone, later presses add the roll', () => {
  const p = { id: 'p_night', name: '  Night DJ ' };
  assert.equal(winkfoldSeed(p, 0), 'Night DJ');
  assert.equal(winkfoldSeed(p, 1), 'Night DJ 1');
  assert.equal(winkfoldSeed(p, 7), 'Night DJ 7');
});

test('an unnamed persona seeds with its id', () => {
  assert.equal(winkfoldSeed({ id: 'p_new', name: '   ' }, 0), 'p_new');
});

test('every offered pack draws a still, self-contained SVG', async () => {
  const { renderAvatarSvg, resolveAvatar, tintColor } = await import('@winkfold/avatars/core');
  for (const { value } of WINKFOLD_PACKS) {
    const svg = renderAvatarSvg({
      name: 'Night DJ',
      variant: value,
      size: AVATAR_TARGET_PX,
      shape: 'auto',
      motion: 'off',
      embedStyles: true,
    });
    assert.match(svg, /^<svg[\s>]/, value);
    assert.match(svg, new RegExp(`width="${AVATAR_TARGET_PX}"`), value);
    // Drawn to a canvas through <img>: anything that reaches outside the
    // document, or foreignObject, would leave a blank or tainted canvas.
    assert.doesNotMatch(svg, /foreignObject|<image\b|url\(\s*['"]?https?:|href="https?:/i, value);
    // The canvas backdrop: a fillStyle the browser can't parse is ignored and
    // leaves the square black, so the tint must be a plain hex colour.
    assert.match(tintColor(resolveAvatar({ name: 'Night DJ', variant: value, shape: 'auto' }).color, 0.7), /^#[0-9A-F]{6}$/i, value);
    // Same name, same face.
    assert.equal(svg, renderAvatarSvg({
      name: 'Night DJ', variant: value, size: AVATAR_TARGET_PX, shape: 'auto', motion: 'off', embedStyles: true,
    }), value);
  }
});
