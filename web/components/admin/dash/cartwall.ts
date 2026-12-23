import type { CartRef } from './grid-layout';

export const cartKey = (cart: CartRef) => `${cart.kind}:${cart.file}`;
export function sameCart(a: CartRef, b: CartRef) { return a.kind === b.kind && a.file === b.file; }

export function moveCart(carts: CartRef[], index: number, direction: -1 | 1): CartRef[] {
  const next = [...carts];
  const target = index + direction;
  const cart = next[index];
  if (!cart || target < 0 || target >= next.length) return carts;
  next.splice(index, 1);
  next.splice(target, 0, cart);
  return next;
}
