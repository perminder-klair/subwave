// Fixture: records when it is closed against when its stream finishes.
// globalThis.__closing is the log (the router runs in-process in the tests).
const log = (what) => (globalThis.__closing ??= []).push(what);
const song = { id: 's1', title: 'Closing', duration: 30 };
export default () => ({
  async song(id) { return id === 's1' ? song : undefined; },
  async album() { return undefined; },
  async artist() { return undefined; },
  async genres() { return []; },
  async albumList() { return []; },
  async songsByGenre() { return []; },
  async randomSongs() { return [song]; },
  async search() { return { artists: [], albums: [], songs: [song] }; },
  async stream() {
    log('stream');
    const body = (async function* () {
      yield new Uint8Array(4);
      await new Promise((ok) => setTimeout(ok, 400));
      yield new Uint8Array(4);
      log('streamed');
    })();
    return { body, headers: { 'content-type': 'audio/wav' } };
  },
  async coverArt() { return undefined; },
  close() { log('close'); },
});
