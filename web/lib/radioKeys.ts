// The keyboard half of a radiogroup built from buttons: one tab stop, and the
// arrow keys move the choice, as a native radio group does. The markup half is
// role="radiogroup" on the container and role="radio" on each button.

import type { KeyboardEvent } from 'react';

const STEP: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Where an arrow key moves the choice from `from` among `count` radios, round
 * the ends; null for any other key. */
export function radioMove(key: string, from: number, count: number): number | null {
  const step = STEP[key];
  if (!step || from < 0 || count < 2) return null;
  return (from + step + count) % count;
}

/** The one radio Tab stops on: the chosen one, else the first. `ids` are the
 * radios that can be picked, in order. */
export function radioTabStop<T extends string>(ids: readonly T[], value: T | null): T | undefined {
  return value !== null && ids.includes(value) ? value : ids[0];
}

/** onKeyDown for the radiogroup: focus moves to the next radio and picks it. */
export function onRadioGroupKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
  // Another control inside a card (a play button) keeps its own keys.
  const to = radioMove(e.key, radios.indexOf(e.target as HTMLButtonElement), radios.length);
  if (to === null) return;
  e.preventDefault();
  radios[to]!.focus();
  radios[to]!.click();
}
