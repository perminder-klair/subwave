// Where an MP4/M4A keeps its index (`moov`), read off the bytes a capped
// download has seen so far.
//
// The analyzer stages only the first ANALYZE_MAX_BYTES of a track. MP3 and FLAC
// describe themselves from the front, but an MP4 cannot be opened at all
// without its `moov`, and iTunes, among others, writes it AFTER the audio: the
// staged prefix was then `ftyp` + `mdat` and nothing a decoder could use
// (#2782). Such a file is read on to its end, up to MP4_STAGE_MAX_BYTES.
//
// `mp4_index_needs` and `fetch_audio` in scripts/analyze_worker.py are the same
// rules for the worker's own download; scripts/analyzer-mp4-staging.test.ts
// drives both from one table.

// The most a trailing-index MP4 is staged to. Past it the prefix stays capped,
// and the analyzer answers `index-past-cap` for what it cannot open.
export const MP4_STAGE_MAX_BYTES = 128 * 1024 * 1024;

// A real file has a handful of top-level atoms. Damage that reads as millions
// of tiny ones is not worth walking.
const MAX_ATOMS = 1024;

/** Walks the top-level atoms of a stream as its chunks arrive. */
export class Mp4IndexProbe {
  private seen = 0;
  private atomAt = 0;
  private atoms = 0;
  private header = Buffer.alloc(0);
  // null: nothing more is needed (no MP4, an unreadable layout, no index to
  // wait for). A number: the index ends there. undefined: not reached yet.
  private indexEnd: number | null | undefined;

  push(chunk: Uint8Array): void {
    const start = this.seen;
    this.seen += chunk.length;
    while (this.indexEnd === undefined) {
      const from = this.atomAt + this.header.length - start;
      if (from >= chunk.length) return;
      this.header = Buffer.concat([this.header, chunk.subarray(from, from + 16 - this.header.length)]);
      if (!this.readAtom()) return;
    }
  }

  /**
   * The offset the file must be read to before a decoder can open it, or null
   * when the bytes already seen are enough, or no further byte would help.
   */
  needs(): number | null {
    // Not even one atom header: nothing says this is an MP4.
    if (this.indexEnd === undefined && this.seen < 8) return null;
    if (this.indexEnd === undefined) return Math.max(this.seen, this.atomAt) + 1;
    return this.indexEnd !== null && this.indexEnd > this.seen ? this.indexEnd : null;
  }

  // One atom header; false while its bytes have not all arrived.
  private readAtom(): boolean {
    const h = this.header;
    if (h.length < 8) return false;
    const kind = h.toString('latin1', 4, 8);
    if (this.atomAt === 0 && kind !== 'ftyp') return this.settle(null);
    let size = h.readUInt32BE(0);
    if (size === 1) {
      if (h.length < 16) return false;
      size = Number(h.readBigUInt64BE(8));
      if (size < 16) return this.settle(null);
    } else if (size === 0) {
      // Runs to the end of the file: an index to wait for, or audio with
      // nothing behind it.
      return this.settle(kind === 'moov' ? Infinity : null);
    } else if (size < 8) {
      return this.settle(null);
    }
    const end = this.atomAt + size;
    if (kind === 'moov') return this.settle(end);
    if (++this.atoms >= MAX_ATOMS) return this.settle(null);
    this.atomAt = end;
    this.header = Buffer.alloc(0);
    return true;
  }

  private settle(end: number | null): true {
    this.indexEnd = end;
    return true;
  }
}

/**
 * How far to read a download that has reached `cap`: further only for an MP4
 * whose index is still ahead and that fits under the ceiling. `declared` is the
 * response's Content-Length, when it gave one.
 */
export function stagingLimit(cap: number, needs: number | null, declared: number | null): number {
  if (needs === null || cap >= MP4_STAGE_MAX_BYTES) return cap;
  // An index that runs to the end of the file has no size to judge.
  if (needs !== Infinity && needs > MP4_STAGE_MAX_BYTES) return cap;
  // Exactly the ceiling would count as incomplete, like exactly the cap does.
  if (declared !== null && declared >= MP4_STAGE_MAX_BYTES) return cap;
  return MP4_STAGE_MAX_BYTES;
}
