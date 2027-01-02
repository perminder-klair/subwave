// The Alexa skill's dispatcher: the handler for each request type and intent,
// and the intent-policy capability (alexa/intent-policy.ts) each named intent
// is gated on.

import { DefaultApiClient, SkillBuilders } from 'ask-sdk-core';
import { messages } from './experience.js';
import { type AlexaCapabilityId } from './intent-policy.js';
import {
  helpResponse,
  inputLocale,
  policyAllows,
  policyDeniedResponse,
  requestSpeech,
} from './handler-kit.js';
import { playbackEventHandler, playResponse, stopResponse } from './playback.js';
import {
  currentShowResponse,
  nowPlayingResponse,
  previousResponse,
  queuePreviewResponse,
  recentTracksResponse,
  stationStatusResponse,
  trackDetailsResponse,
  upcomingResponse,
} from './info-intents.js';
import { reminderPermissionResponse, requestReminderResponse } from './reminder-flow.js';
import {
  cancelRequestResponse,
  dedicationResponse,
  listenerFeatureRequestResponse,
  noResponse,
  replaceRequestResponse,
  requestSongResponse,
  requestStatusResponse,
  yesResponse,
} from './request-flow.js';
import { defaultRuntime, type AlexaRuntime } from './runtime.js';

function intentHandler(names: readonly string[], handle: (input: any) => any) {
  return {
    canHandle: (input: any) =>
      input.requestEnvelope.request.type === 'IntentRequest' &&
      names.includes(input.requestEnvelope.request.intent?.name),
    handle,
  };
}

function policyIntentHandler(
  runtime: AlexaRuntime,
  names: readonly string[],
  capability: AlexaCapabilityId,
  handle: (input: any) => any,
) {
  return intentHandler(names, input => {
    if (!policyAllows(input, runtime, capability)) return policyDeniedResponse(input, runtime, capability);
    return handle(input);
  });
}

function policyRequestHandler(
  runtime: AlexaRuntime,
  canHandle: (input: any) => boolean,
  capability: AlexaCapabilityId,
  handle: (input: any) => any,
) {
  return {
    canHandle,
    handle: (input: any) => {
      if (!policyAllows(input, runtime, capability)) return policyDeniedResponse(input, runtime, capability);
      return handle(input);
    },
  };
}

/**
 * Build the official Alexa Custom Skill SDK dispatcher.
 *
 * The runtime is injected so this public behavior can be tested without an
 * Icecast process and so every request observes the current station name and
 * settings rather than a value captured at controller startup.
 */
export function createAlexaSkill(runtime: AlexaRuntime = defaultRuntime()) {
  const configured = runtime.getSettings();
  const builder = SkillBuilders.custom()
    .withSkillId(configured.skillId || '__disabled__')
    .withApiClient(new DefaultApiClient());

  return builder
    .addRequestHandler('LaunchRequest', (input: any) => policyAllows(input, runtime, 'playback.start')
      ? playResponse(input, runtime, messages(inputLocale(input)).starting)
      : policyDeniedResponse(input, runtime, 'playback.start'))
    .addRequestHandlers(
      policyIntentHandler(runtime, ['RequestSongIntent'], 'request.song', input => requestSongResponse(input, runtime)),
      policyIntentHandler(runtime, ['DedicationIntent'], 'request.dedication', input => dedicationResponse(input, runtime)),
      policyIntentHandler(runtime, ['RequestReminderIntent'], 'request.reminder', input => requestReminderResponse(input, runtime)),
      policyIntentHandler(runtime, ['AMAZON.YesIntent'], 'system.dialog', input => yesResponse(input, runtime)),
      policyIntentHandler(runtime, ['AMAZON.NoIntent'], 'system.dialog', input => noResponse(input, runtime)),
      policyIntentHandler(runtime, ['RequestStatusIntent'], 'request.status', input => requestStatusResponse(input, runtime)),
      policyIntentHandler(runtime, ['CancelRequestIntent'], 'request.cancel', input => cancelRequestResponse(input, runtime)),
      policyIntentHandler(runtime, ['ReplaceRequestIntent'], 'request.replace', input => replaceRequestResponse(input, runtime)),
      policyIntentHandler(runtime, ['NowPlayingIntent', 'WhatIsPlayingIntent', 'CurrentSongIntent'], 'track.now', input =>
        nowPlayingResponse(input, runtime)),
      policyIntentHandler(runtime, ['PreviousTrackIntent'], 'track.previous', input => previousResponse(input, runtime)),
      policyIntentHandler(runtime, ['UpcomingIntent', 'NextSongIntent', 'WhatIsNextIntent'], 'track.upcoming', input =>
        upcomingResponse(input, runtime)),
      policyIntentHandler(runtime, ['QueuePreviewIntent'], 'queue.preview', input => queuePreviewResponse(input, runtime)),
      policyIntentHandler(runtime, ['MoreLikeThisIntent'], 'request.similar', input => listenerFeatureRequestResponse(input, runtime, 'moreLikeThis')),
      policyIntentHandler(runtime, ['AnotherByArtistIntent'], 'request.same-artist', input => listenerFeatureRequestResponse(input, runtime, 'anotherByArtist')),
      policyIntentHandler(runtime, ['RecentTracksIntent'], 'track.recent', input => recentTracksResponse(input, runtime)),
      policyIntentHandler(runtime, ['TrackDetailsIntent'], 'track.details', input => trackDetailsResponse(input, runtime)),
      policyIntentHandler(runtime, ['CurrentShowIntent'], 'show.current', input => currentShowResponse(input, runtime)),
      policyIntentHandler(runtime, ['StationStatusIntent'], 'station.status', input => stationStatusResponse(input, runtime)),
      policyIntentHandler(runtime, ['StartRadioIntent', 'PlayRadioIntent'], 'playback.start', input =>
        playResponse(input, runtime, messages(inputLocale(input)).starting)),
      policyIntentHandler(runtime, ['AMAZON.ResumeIntent'], 'playback.start', input =>
        playResponse(input, runtime, messages(inputLocale(input)).resuming)),
      policyIntentHandler(runtime, ['AMAZON.PauseIntent'], 'playback.pause', input =>
        stopResponse(input, messages(inputLocale(input)).paused)),
      policyIntentHandler(runtime, ['AMAZON.StopIntent'], 'playback.stop', input =>
        stopResponse(input, messages(inputLocale(input)).stopped)),
      policyIntentHandler(runtime, ['AMAZON.CancelIntent'], 'playback.stop', input =>
        stopResponse(input, messages(inputLocale(input)).stopped)),
      policyIntentHandler(runtime, ['AMAZON.HelpIntent', 'AMAZON.FallbackIntent'], 'system.help', (input: any) =>
        helpResponse(input)),
      {
        canHandle: (input: any) => input.requestEnvelope.request.type === 'SessionEndedRequest',
        handle: () => ({}),
      },
      policyIntentHandler(runtime, ['AMAZON.NavigateHomeIntent'], 'playback.stop', (input: any) =>
        stopResponse(input, messages(inputLocale(input)).stopped)),
      policyRequestHandler(
        runtime,
        (input: any) => input.requestEnvelope.request.type === 'Connections.Response'
          && input.requestEnvelope.request.name === 'AskFor',
        'request.reminder',
        (input: any) => reminderPermissionResponse(input, runtime),
      ),
      playbackEventHandler(runtime),
      {
        canHandle: (input: any) => input.requestEnvelope.request.type === 'IntentRequest',
        handle: (input: any) => helpResponse(input),
      },
    )
    .addErrorHandler(
      () => true,
      (input: any) => requestSpeech(input, messages(inputLocale(input)).error),
    )
    .create();
}
