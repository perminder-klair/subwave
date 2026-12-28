// A song lookup for the now-playing dig on DuckDuckGo (#2757). Its Instant
// Answer API answers the NAME of a thing, never keywords, so the dig's own query
// ("<artist> "<title>" song producer sample …") came back empty for every song
// tried and the skill had nothing to air. When that happens the song is asked
// for by name instead.
//
// Applied to the services a skill's tool is handed (segment-tools.ts), keyed by
// kind, not written into the dig's tool.mjs: state/skills is seeded once, so a
// station keeps the tool it first booted with. The tool's own search still runs
// first and is kept whenever it finds anything, so an edited dig loses nothing.
//
// A bare title often names something else ("Kerala", "Archangel"), and the dig
// passes an `answer` on unchecked, so an answer counts only when its opening
// says it is a recording, by this artist, with this title. The album a title
// track is named after is not the song, so its entry doesn't count either.

import { stripTitleNoise } from '../music/musicbrainz.js';
import { get as getSettings } from '../settings.js';
import type { SearchResponse } from './search-snippet.js';
import type { searchWeb } from './web-search.js';

// How much of an answer has to identify the song: an encyclopedia opening says
// what its subject is and who made it in the first sentence or two.
const OPENING_CHARS = 300;
// The first of these nouns after "is" says what the subject is. "Instrumental"
// is one only on its own: "an instrumental hip hop album" is an album.
const SUBJECT = /\b(?:is|was|are)\b[^.]{0,120}?\b(?:(album(?!\s+track)|EP)|(?:song|single|track|composition|ballad|recording|medley)(?!\s+(?:album|EP)\b)|instrumental(?=\s+(?:by|from|on|written|composed|recorded|piece|tune)\b))\b/iu;

function isARecording(opening: string): boolean {
  const subject = SUBJECT.exec(opening);
  return subject !== null && subject[1] === undefined;
}

// Case, accents and punctuation differ between a file's tags and an article.
function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function names(text: string, name: string): boolean {
  const wanted = fold(name);
  return Boolean(wanted) && ` ${fold(text)} `.includes(` ${wanted} `);
}

// The names an article would use: no "(Remastered)", " - Radio Edit" or guest
// credit. Only a guest credit is cut from the artist, never "&" or a comma,
// which belong to "Earth, Wind & Fire".
export function songNames(artist: string, title: string): { artist: string; title: string } {
  const version = /\s+[-–]\s+[^-–]*\b(?:remaster(?:ed)?|edit|version|mix|remix|live|mono|stereo)\b[^-–]*$/iu;
  return {
    artist: artist.replace(/\s+[([]?(?:feat\.?|ft\.?|featuring)\s.*$/iu, '').trim() || artist.trim(),
    title: stripTitleNoise(title.replace(version, '')) || title.trim(),
  };
}

export function identifiesSong(answer: string, song: { artist: string; title: string }): boolean {
  const opening = answer.slice(0, OPENING_CHARS);
  return isARecording(opening) && names(opening, song.artist) && names(opening, song.title);
}

const isEmpty = (found: SearchResponse) => !found.answer.trim() && found.results.length === 0;

type Search = (query: string) => Promise<SearchResponse>;

// Most specific form first. Asked together: each is small, and the tool has one
// 8 s limit for everything it does. Only the answer is kept, because the related
// topics beside it are about other things. A lookup that failed is thrown only
// when none of the others found the song, so "could not ask" is never reported
// as "nothing there".
export async function lookupSong(track: { artist: string; title: string }, search: Search): Promise<SearchResponse> {
  const song = songNames(track.artist, track.title);
  const asked = await Promise.allSettled(
    [`${song.title} (${song.artist} song)`, `${song.title} (song)`, song.title].map((query) => search(query)),
  );
  for (const reply of asked) {
    if (reply.status === 'fulfilled' && identifiesSong(reply.value.answer, song)) {
      return { answer: reply.value.answer, results: [] };
    }
  }
  const failed = asked.find((reply): reply is PromiseRejectedResult => reply.status === 'rejected');
  if (failed) throw failed.reason;
  return { answer: '', results: [] };
}

// The two station services this reads. Declared here because the full type lives
// inside llm/internal, which only the llm barrels may import.
interface DigServices {
  searchWeb: typeof searchWeb;
  nowPlaying: () => { artist?: string; title?: string } | null;
}

// The services a skill's tool gets. Every skill but the dig, and the dig on any
// other provider, gets them untouched.
export function servicesForSkill<S extends DigServices>(kind: unknown, services: S): S {
  if (kind !== 'now-playing-dig') return services;
  return {
    ...services,
    searchWeb: async (query, opts) => {
      // Read before the search, as the dig reads it: the song can change while
      // the search is out, and the dig would pair its song with the next one's facts.
      const track = services.nowPlaying();
      const provider = getSettings().search?.provider || 'duckduckgo';
      const found = await services.searchWeb(query, opts);
      if (provider !== 'duckduckgo' || !isEmpty(found) || !track?.artist || !track?.title) return found;
      return lookupSong({ artist: track.artist, title: track.title }, (name) => services.searchWeb(name));
    },
  };
}
