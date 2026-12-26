// The last lines of a file, read from its end. radio.log is only rotated on
// boot, past 50 MB, and GET /debug asks for its last 100 lines every 2 s while
// the page is open: reading it whole cost more than the rest of the snapshot.

import { open } from 'node:fs/promises';

const CHUNK_BYTES = 64 * 1024;
/** What a log of absurdly long lines may cost; past it the oldest line is cut short. */
const MAX_BYTES = 4 * 1024 * 1024;
const NEWLINE = 0x0a;

/** Exactly `text.split('\n').slice(-lines).join('\n')`, up to MAX_BYTES. */
export async function tailLines(path: string, lines: number, maxBytes = MAX_BYTES): Promise<string> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const chunks: Buffer[] = [];
    let start = size;
    let newlines = 0;
    // `lines` newlines from the end is where the first wanted line begins.
    while (start > 0 && newlines < lines && size - start < maxBytes) {
      const length = Math.min(CHUNK_BYTES, start, maxBytes - (size - start));
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await file.read(chunk, 0, length, start - length);
      // Shorter than it was a moment ago: the log was rotated under the read.
      if (bytesRead < length) return (await file.readFile('utf8')).split('\n').slice(-lines).join('\n');
      for (const byte of chunk) if (byte === NEWLINE) newlines += 1;
      chunks.unshift(chunk);
      start -= length;
    }
    // Decoded in one piece, so a character split across two chunks survives.
    return Buffer.concat(chunks).toString('utf8').split('\n').slice(-lines).join('\n');
  } finally {
    await file.close();
  }
}
