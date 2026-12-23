import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartKey, moveCart } from './cartwall';
import { parseLayouts } from './grid-layout';
import type { CartRef } from './grid-layout';

test('cart order and selections survive saving', () => {
  const carts: CartRef[] = [{ kind: 'sfx', file: 'airhorn' }, { kind: 'jingles', file: 'ident.wav' }];
  const moved = moveCart(carts, 1, -1);
  assert.equal(cartKey(moved[0]!), 'jingles:ident.wav');
  assert.equal(cartKey(carts[0]!), 'sfx:airhorn');
  assert.deepEqual(moveCart(carts, 0, -1), carts);
  const card = { id: 'custom-cart', kind: 'cartwall', name: 'Studio', carts: moved };
  assert.deepEqual(parseLayouts(JSON.stringify({ customCards: [card] })).customCards, [card]);
});
