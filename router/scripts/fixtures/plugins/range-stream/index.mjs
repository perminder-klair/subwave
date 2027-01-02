// Fixture: a source that honours Range the way a file server does, so a test
// can see the router hand the caller's Range to stream() and the 206, its
// Content-Range and the slice back unchanged. globalThis.__rangeStream keeps
// the ranges stream() was asked for. (The router runs in-process in the HTTP
// tests, so the test reads them.)
const song = { id: 'r1', title: 'Ranged', duration: 30, suffix: 'flac' };
const FILE = Uint8Array.from({ length: 10000 }, (_, i) => (i * 13 + 7) % 256);
const seen = (globalThis.__rangeStream ??= { ranges: [] });

export default () => ({
  async song(id) { return id === 'r1' ? song : undefined; },
  async album() { return undefined; },
  async artist() { return undefined; },
  async genres() { return []; },
  async albumList() { return []; },
  async songsByGenre() { return []; },
  async randomSongs() { return [song]; },
  async search() { return { artists: [], albums: [], songs: [song] }; },
  async stream(id, { range }) {
    if (id !== 'r1') return undefined;
    seen.ranges.push(range ?? null);
    const headers = { 'content-type': 'audio/flac', 'accept-ranges': 'bytes' };
    const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
    if (!m) return { body: FILE, headers };
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : FILE.length - 1;
    return {
      status: 206,
      body: FILE.slice(from, to + 1),
      headers: { ...headers, 'content-range': `bytes ${from}-${to}/${FILE.length}` },
    };
  },
  async coverArt() { return undefined; },
});
