// The browser's `node:fs`, for the one package whose entry imports it without
// a browser path to take it there: tui (the TTY skin's console face). Only
// tui's `runApp` writes through it, to the terminal, and the skin never calls
// that; it composes headless (skins/tty/term/tuiScreen.ts). Aliased for the
// browser alone in next.config.js, so the server keeps the real module.

export function writeSync(): number {
  return 0;
}

export default { writeSync };
