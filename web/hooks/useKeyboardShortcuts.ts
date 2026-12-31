'use client';

import { useEffect, useRef } from 'react';

const TEXT_INPUT_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const NOT_TYPED_INTO = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset']);

function isTextEntry(el: EventTarget | null): boolean {
  if (!el) return false;
  if (!(el instanceof HTMLElement)) return false;
  // A slider or a checkbox is an <input> too, and nobody types into one.
  if (el instanceof HTMLInputElement && NOT_TYPED_INTO.has(el.type)) return false;
  if (TEXT_INPUT_TAGS.has(el.tagName)) return true;
  return el.isContentEditable === true;
}

/** Keys a listener expects to repeat while held; every other shortcut fires once a press. */
const REPEATS = new Set(['arrowup', 'arrowdown']);

/** True when the browser is about to give this key to the focused control itself, so a shortcut on
 *  top would do a second thing. Space presses a button reached with the keyboard; one left
 *  focused by a click keeps Space for the shortcut, or a listener who muted couldn't pause. */
function controlOwnsKey(el: EventTarget | null, key: string, reachedByKeyboard: boolean): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (key === 'space') {
    return reachedByKeyboard && el.matches('button, summary, [role="button"], input[type="checkbox"], input[type="radio"]');
  }
  return key.startsWith('arrow') && el.matches('input[type="range"], input[type="radio"]');
}

export type ShortcutHandler = (e: KeyboardEvent) => void;
export type ShortcutHandlers = Record<string, ShortcutHandler | undefined>;

export interface UseKeyboardShortcutsOptions {
  disabled?: boolean;
}

// Bare keys yield to text entry and disabled state. Cmd/Ctrl+K remains available to toggle the
// palette. Refs keep the window listener stable across renders.
export function useKeyboardShortcuts(
  handlers: ShortcutHandlers,
  { disabled = false }: UseKeyboardShortcutsOptions = {},
): void {
  const handlersRef = useRef<ShortcutHandlers>(handlers);
  handlersRef.current = handlers;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    // Asked as focus lands, not at the key: Chromium turns :focus-visible on for a clicked button
    // the moment any key goes down.
    let reachedByKeyboard = false;
    const onFocusIn = (e: FocusEvent) => {
      reachedByKeyboard = e.target instanceof Element && e.target.matches(':focus-visible');
    };
    const onPointerDown = () => { reachedByKeyboard = false; };

    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat && !REPEATS.has(e.key.toLowerCase())) return;

      // Respect earlier handlers so one keypress performs only one action.
      if (e.defaultPrevented) return;

      // Allow Cmd/Ctrl+K during text entry; leave other modified keys to the browser.
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          const run = handlersRef.current['mod+k'];
          if (run) {
            e.preventDefault();
            run(e);
          }
        }
        return;
      }

      if (disabledRef.current || isTextEntry(e.target)) return;

      const key = e.key === ' ' ? 'space' : e.key.toLowerCase();
      const run = handlersRef.current[key];
      if (!run || controlOwnsKey(e.target, key, reachedByKeyboard)) return;
      e.preventDefault();
      run(e);
    }

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);
}
