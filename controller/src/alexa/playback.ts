// Playing the live stream on an Alexa device: the AudioPlayer directives, the
// signed stream URL a protected station hands Alexa, and the AudioPlayer and
// PlaybackController callbacks, with the retry after a failed play.

import { escapeXmlCharacters } from 'ask-sdk-core';
import { createAlexaStreamToken, DEFAULT_ALEXA_TOKEN_TTL_HOURS } from './token.js';
import { audioPlayerMetadata, messages } from './experience.js';
import { inputLocale } from './handler-kit.js';
import type { AlexaRuntime, AlexaTrack } from './runtime.js';
import { BoundedKeyMap } from '../util/bounded-key-map.js';
import { LIMITER_MAX_KEYS } from '../middleware/ratelimit.js';

function stationName(runtime: AlexaRuntime): string {
  return runtime.getSettings().station.trim() || 'SUB/WAVE';
}

function offlineResponse(input: any) {
  const copy = messages(inputLocale(input));
  return input.responseBuilder
    .speak(copy.offline)
    .withShouldEndSession(true)
    .getResponse();
}

export function playbackStreamUrl(runtime: AlexaRuntime): string {
  const current = runtime.getSettings();
  if (!current.streamUrl) return '';
  if (current.listenerAuth !== true) return current.streamUrl;

  const mount = current.streamMount || '/stream.mp3';
  const token = createAlexaStreamToken(
    current.listenerPassword || '',
    mount,
    current.tokenTtlSeconds || DEFAULT_ALEXA_TOKEN_TTL_HOURS * 3600,
  );
  if (!token) return '';
  const separator = current.streamUrl.includes('?') ? '&' : '?';
  return `${current.streamUrl}${separator}auth=${encodeURIComponent(token)}`;
}

export async function playResponse(input: any, runtime: AlexaRuntime, opening: string) {
  const station = stationName(runtime);
  const streamUrl = playbackStreamUrl(runtime);
  if (!runtime.isStreamOnline() || !streamUrl) return offlineResponse(input);

  let track: AlexaTrack | null = null;
  try {
    track = runtime.nowPlaying ? await runtime.nowPlaying() : null;
  } catch {
    // Metadata is optional. Do not prevent live playback when the catalogue is unavailable.
  }
  const response = input.responseBuilder
    .speak(`${escapeXmlCharacters(opening)} ${escapeXmlCharacters(station)}.`)
    .addDirective({
      type: 'AudioPlayer.Play',
      playBehavior: 'REPLACE_ALL',
      audioItem: {
        stream: {
          url: streamUrl,
          token: 'subwave-live-stream',
          offsetInMilliseconds: 0,
        },
        metadata: audioPlayerMetadata(track, station),
      },
    });
  return response.withShouldEndSession(true).getResponse();
}

export function stopResponse(input: any, message: string) {
  return input.responseBuilder
    .speak(message)
    .addAudioPlayerStopDirective()
    .withShouldEndSession(true)
    .getResponse();
}

async function playbackDirectiveResponse(
  input: any,
  runtime: AlexaRuntime,
  behavior: 'REPLACE_ALL' | 'ENQUEUE' = 'REPLACE_ALL',
) {
  const station = stationName(runtime);
  const streamUrl = playbackStreamUrl(runtime);
  if (!runtime.isStreamOnline() || !streamUrl) {
    return input.responseBuilder.withShouldEndSession(true).getResponse();
  }
  let track: AlexaTrack | null = null;
  try {
    track = runtime.nowPlaying ? await runtime.nowPlaying() : null;
  } catch {
    // Playback recovery does not depend on metadata being available.
  }
  return input.responseBuilder
    .addDirective({
      type: 'AudioPlayer.Play',
      playBehavior: behavior,
      audioItem: {
        stream: {
          url: streamUrl,
          token: `subwave-live-stream-${Date.now()}`,
          offsetInMilliseconds: 0,
        },
        metadata: audioPlayerMetadata(track, station),
      },
    })
    .withShouldEndSession(true)
    .getResponse();
}

const PLAYBACK_FAILURE_RETRY_WINDOW_MS = 30_000;
// Last retry time per AudioPlayer token. Every play mints a fresh token, so a
// plain Map would grow for the life of the process; a record is spent once its
// retry window has passed.
const playbackFailureRetries = new BoundedKeyMap<number>({
  maxKeys: LIMITER_MAX_KEYS,
  isLive: (lastRetry, now) => now - lastRetry < PLAYBACK_FAILURE_RETRY_WINDOW_MS,
});

function emptyPlaybackResponse(input: any) {
  return input.responseBuilder.withShouldEndSession(true).getResponse();
}

export function playbackEventHandler(runtime: AlexaRuntime) {
  const audioEvents = new Set([
    'AudioPlayer.PlaybackStarted',
    'AudioPlayer.PlaybackFinished',
    'AudioPlayer.PlaybackStopped',
    'AudioPlayer.PlaybackNearlyFinished',
    'AudioPlayer.PlaybackFailed',
  ]);
  const controllerEvents = new Set([
    'PlaybackController.NextCommandIssued',
    'PlaybackController.PreviousCommandIssued',
    'PlaybackController.PauseCommandIssued',
    'PlaybackController.PlayCommandIssued',
  ]);
  return {
    canHandle: (input: any) => {
      const type = input.requestEnvelope?.request?.type;
      return audioEvents.has(type) || controllerEvents.has(type);
    },
    handle: async (input: any) => {
      const type = input.requestEnvelope.request.type;
      if (type === 'AudioPlayer.PlaybackFailed') {
        const token = String(input.requestEnvelope.request.token || 'unknown');
        const now = Date.now();
        const last = playbackFailureRetries.get(token) || 0;
        if (now - last >= PLAYBACK_FAILURE_RETRY_WINDOW_MS) {
          playbackFailureRetries.set(token, now, now);
          return playbackDirectiveResponse(input, runtime);
        }
        return emptyPlaybackResponse(input);
      }
      if (type === 'PlaybackController.PlayCommandIssued') return playbackDirectiveResponse(input, runtime);
      if (type === 'PlaybackController.PauseCommandIssued') {
        return input.responseBuilder.addAudioPlayerStopDirective().withShouldEndSession(true).getResponse();
      }
      // Next/Previous and all AudioPlayer lifecycle callbacks are acknowledged
      // without speech. A live stream has no seekable item to advance.
      return emptyPlaybackResponse(input);
    },
  };
}
