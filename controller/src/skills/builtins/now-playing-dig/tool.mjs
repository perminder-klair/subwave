// Now-playing dig — a concrete, verifiable detail about the EXACT track on air
// (producer, sample, B-side, chart, backstory), grounded in a real web search.
// `ready` gates on a search provider; returns available:false when nothing
// solid comes back so the DJ never invents trivia.
export const description = 'Search the web for a specific, verifiable detail about the exact track currently on air (producer, sample, B-side, chart, backstory).';

export const ready = (services) => services.searchReady();

// A generic track title can appear in entirely unrelated results. A result is
// only evidence for this exact-track skill when it names the current artist.
function mentionsArtist(text, artist) {
  const escaped = artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'iu').test(text);
  } catch {
    return text.toLowerCase().includes(artist.toLowerCase());
  }
}

export default async function digCurrentTrack(ctx, state, services) {
  const cur = services.nowPlaying();
  const artist = cur?.artist;
  const title = cur?.title;
  if (!artist || !title || /^unknown/i.test(artist) || /^unknown/i.test(title)) return { available: false };
  const trackKey = `${artist} — ${title}`;
  const alreadyDug = trackKey === state.lastDugTrack;
  // The purpose, for providers that rank by one (Keenable, #2553), written
  // from the library's own artist and title.
  const data = await services.searchWeb(`${artist} "${title}" song producer sample b-side chart story`, {
    objective: `Find a verifiable detail about the song "${title}" by ${artist}: its producer, a sample it uses, a B-side, its chart history or the story behind it.`,
  });
  state.lastDugTrack = trackKey;
  const answer = (data.answer || '').trim();
  const sources = (data.results || [])
    .filter(r => mentionsArtist(`${r.title || ''} ${r.content || ''}`, artist))
    .slice(0, 3)
    .map(r => `${r.title}: ${(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 240)}`);
  if (!answer && sources.length === 0) return { available: false };
  return { artist, title, alreadyDug, answer, sources };
}
