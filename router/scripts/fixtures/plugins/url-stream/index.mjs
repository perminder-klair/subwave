// Fixture: answers stream() with a URL, as the Plex and Jellyfin sources do, so
// the router fetches the file itself. The test names the URL in the config.
const song = { id: 'u1', title: 'By URL', duration: 30 };
export default ({ config }) => ({
  async song(id) { return id === 'u1' ? song : undefined; },
  async album() { return undefined; },
  async artist() { return undefined; },
  async genres() { return []; },
  async albumList() { return []; },
  async songsByGenre() { return []; },
  async randomSongs() { return [song]; },
  async search() { return { artists: [], albums: [], songs: [song] }; },
  async stream(id) { return id === 'u1' ? { url: config.url } : undefined; },
  async coverArt() { return undefined; },
});
