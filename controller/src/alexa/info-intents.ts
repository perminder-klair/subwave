// Alexa intents that answer from the station alone: what is playing, next,
// previous and recent, the queue, a track's details, the show on air and
// whether the station is online.

import { escapeXmlCharacters } from 'ask-sdk-core';
import { messages, trackSpeech } from './experience.js';
import { type AlexaCurrentShow, type AlexaTrackDetails } from './listener-features.js';
import { dynamicSpeech, inputLocale, requestSpeech } from './handler-kit.js';
import {
  defaultRuntime,
  featureTrack,
  listenerFeatures,
  type AlexaRuntime,
} from './runtime.js';

export async function nowPlayingResponse(input: any, runtime: AlexaRuntime) {
  const track = runtime.nowPlaying
    ? await runtime.nowPlaying()
    : await defaultRuntime().nowPlaying!();
  const copy = messages(inputLocale(input));
  return requestSpeech(
    input,
    track ? copy.current(trackSpeech(track)) : copy.noCurrent,
  );
}

export async function upcomingResponse(input: any, runtime: AlexaRuntime) {
  const tracks = runtime.upcoming
    ? await runtime.upcoming()
    : await defaultRuntime().upcoming!();
  const next = tracks.find(track => track.title.trim() && track.artist.trim());
  const copy = messages(inputLocale(input));
  return requestSpeech(
    input,
    next ? copy.next(trackSpeech(next)) : copy.noNext,
  );
}

export async function previousResponse(input: any, runtime: AlexaRuntime) {
  const track = runtime.previous
    ? await runtime.previous()
    : await defaultRuntime().previous!();
  const copy = messages(inputLocale(input));
  return requestSpeech(
    input,
    track ? copy.previous(trackSpeech(track)) : copy.noPrevious,
  );
}

export async function queuePreviewResponse(input: any, runtime: AlexaRuntime) {
  const tracks = runtime.upcoming
    ? await runtime.upcoming()
    : await defaultRuntime().upcoming!();
  const copy = messages(inputLocale(input));
  const selected = tracks.filter(track => track.title.trim() && track.artist.trim()).slice(0, 3);
  return requestSpeech(
    input,
    selected.length ? copy.nextMany(selected.map(trackSpeech).join(', ')) : copy.noNext,
  );
}

type AlexaDetailType = 'album' | 'artist' | 'year' | 'genre' | 'language' | 'all';

function detailType(input: any): AlexaDetailType {
  const value = String(input.requestEnvelope?.request?.intent?.slots?.detailType?.value || '')
    .trim().toLocaleLowerCase();
  if (value === 'album' || value === 'artist' || value === 'year' || value === 'genre' || value === 'language') {
    return value;
  }
  return 'all';
}

function detailLabels(locale: string | null | undefined): { unavailable: string; all: string; labels: Record<AlexaDetailType, string> } {
  if (inputLocale({ requestEnvelope: { request: { locale } } }) === 'hi-IN') {
    return {
      unavailable: 'उपलब्ध नहीं',
      all: 'सारी जानकारी',
      labels: { album: 'album', artist: 'artist', year: 'year', genre: 'genre', language: 'language', all: 'सारी जानकारी' },
    };
  }
  return {
    unavailable: 'unavailable',
    all: 'all details',
    labels: { album: 'album', artist: 'artist', year: 'year', genre: 'genre', language: 'language', all: 'all details' },
  };
}

function detailFields(details: AlexaTrackDetails, requested: AlexaDetailType, locale: string | null | undefined): string {
  const labels = detailLabels(locale);
  const values: Record<Exclude<AlexaDetailType, 'all'>, string | null> = {
    album: details.album,
    artist: details.artist,
    year: details.year == null ? null : String(details.year),
    genre: details.genre,
    language: details.language,
  };
  const keys: Array<Exclude<AlexaDetailType, 'all'>> = requested === 'all'
    ? ['album', 'artist', 'year', 'genre', 'language']
    : [requested];
  return keys.map(key => `${labels.labels[key]} ${values[key] ? `"${escapeXmlCharacters(values[key] as string)}"` : labels.unavailable}`).join(', ');
}

export async function recentTracksResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  try {
    const tracks = await listenerFeatures(runtime).recentTracks();
    return requestSpeech(input, tracks.length
      ? copy.recent(tracks.map(track => trackSpeech(featureTrack(track))).join(', '))
      : copy.recentEmpty);
  } catch {
    return requestSpeech(input, copy.recentEmpty);
  }
}

export async function trackDetailsResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  let result;
  try {
    result = await listenerFeatures(runtime).trackDetails();
  } catch {
    return requestSpeech(input, copy.featureFailed);
  }
  if (result.kind === 'no-current') return requestSpeech(input, copy.noCurrent);
  if (result.kind === 'no-match') return requestSpeech(input, copy.featureNoMatch);
  const requested = detailType(input);
  const labels = detailLabels(inputLocale(input));
  const details = result.value;
  return requestSpeech(
    input,
    copy.details(
      escapeXmlCharacters(details.title),
      labels.labels[requested],
      detailFields(details, requested, inputLocale(input)),
    ),
  );
}

export async function currentShowResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  let show: AlexaCurrentShow | null = null;
  try {
    show = await listenerFeatures(runtime).currentShow();
  } catch {
    // A show lookup is informational; use the same grounded no-show response
    // when schedule state is unavailable instead of inventing a programme.
  }
  if (!show?.name) {
    return requestSpeech(input, copy.noShow(show?.dj ? escapeXmlCharacters(show.dj) : null));
  }
  const dj = dynamicSpeech(show.dj, 'the DJ');
  const guests = (Array.isArray(show.guests) ? show.guests : [])
    .map(guest => escapeXmlCharacters(guest)).join(', ');
  return requestSpeech(input, copy.currentShow(escapeXmlCharacters(show.name), dj, guests));
}

export async function stationStatusResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  return requestSpeech(input, runtime.isStreamOnline() ? copy.stationOnline : copy.stationOffline);
}
