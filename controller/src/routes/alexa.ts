import express from 'express';
import { DefaultApiClient, SkillBuilders } from 'ask-sdk-core';
import { ExpressAdapter } from 'ask-sdk-express-adapter';
import * as settings from '../settings.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  alexaStreamOptions,
  alexaStreamUrl,
  effectiveAlexaStreamMount,
} from '../alexa/stream.js';
import {
  DEFAULT_ALEXA_TOKEN_TTL_HOURS,
} from '../alexa/token.js';
import { alexaPatchSchema } from '../schemas/settings.js';
import {
  messages,
} from '../alexa/experience.js';
import {
  alexaIntentGroups,
  defaultAlexaIntentPolicy,
  type AlexaCapabilityId,
} from '../alexa/intent-policy.js';
import { configuredSiteUrl } from '../stations/identity.js';
import { defaultRuntime, type AlexaRuntime } from '../alexa/runtime.js';
import {
  inputLocale,
  helpResponse,
  policyDeniedResponse,
  policyAllows,
  requestSpeech,
} from '../alexa/handler-kit.js';
import { playResponse, stopResponse, playbackEventHandler } from '../alexa/playback.js';
import { testAlexaConnection, type AlexaConnectionTestDraft } from '../alexa/connection-test.js';
import {
  nowPlayingResponse,
  upcomingResponse,
  previousResponse,
  queuePreviewResponse,
  recentTracksResponse,
  trackDetailsResponse,
  currentShowResponse,
  stationStatusResponse,
} from '../alexa/info-intents.js';
import { requestReminderResponse, reminderPermissionResponse } from '../alexa/reminder-flow.js';
import {
  listenerFeatureRequestResponse,
  dedicationResponse,
  requestSongResponse,
  requestStatusResponse,
  cancelRequestResponse,
  replaceRequestResponse,
  yesResponse,
  noResponse,
} from '../alexa/request-flow.js';

const router = express.Router();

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

function runAdapter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const runtime = defaultRuntime();
  const adapterHandlers = new ExpressAdapter(createAlexaSkill(runtime)).getRequestHandlers();
  let index = 0;
  const run: express.NextFunction = (error?: unknown) => {
    if (error) return next(error);
    const handler = adapterHandlers[index++];
    if (!handler) return next();
    void handler(req, res, run);
  };
  run();
}

router.post('/alexa', (req, res, next) => {
  const current = defaultRuntime().getSettings();
  if (current.privatePlayer === true) {
    return res.status(404).json({ error: 'Alexa is unavailable while the station player is private' });
  }
  if (!current.enabled || !current.skillId) {
    return res.status(404).json({ error: 'Alexa integration is disabled' });
  }
  if (!current.streamUrl) {
    return res.status(503).json({ error: 'Alexa requires SITE_URL to point to the public station URL' });
  }
  return runAdapter(req, res, next);
});

router.get('/alexa/connection', requireAdmin, (_req, res) => {
  const current = settings.get();
  const siteUrl = configuredSiteUrl();
  const streamMount = effectiveAlexaStreamMount(current.alexa?.streamMount, current.stream);
  res.json({
    station: current.station || 'SUB/WAVE',
    stationDescription: current.stationDescription || '',
    siteUrl,
    webhookUrl: siteUrl ? `${siteUrl}/api/alexa` : '',
    streamMount,
    streamUrl: alexaStreamUrl(siteUrl, streamMount),
    streamOptions: alexaStreamOptions(current.stream),
    listenerAuth: current.privacy?.listenerAuth === true,
    directSkill: {
      enabled: current.alexa?.enabled === true,
      skillId: typeof current.alexa?.skillId === 'string' ? current.alexa.skillId : '',
      tokenTtlHours: current.alexa?.tokenTtlHours || DEFAULT_ALEXA_TOKEN_TTL_HOURS,
    },
    intentPolicy: current.alexa?.intentPolicy || defaultAlexaIntentPolicy(),
    intentGroups: alexaIntentGroups(),
  });
});

// This route shares the Alexa router with the raw-body skill webhook.
// configureHttp skips JSON parsing for the skill webhook so Amazon's signature
// verification sees the original bytes; parse this small admin-only draft
// explicitly instead of letting it fall through as an empty object.
router.post('/alexa/connection/test', requireAdmin, express.json({ limit: '10kb' }), async (req, res) => {
  try {
    const saved = defaultRuntime().getSettings();
    const parsed = alexaPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid Alexa draft settings',
      });
    }
    const draft: AlexaConnectionTestDraft = {
      enabled: parsed.data.enabled ?? saved.enabled,
      skillId: parsed.data.skillId ?? saved.skillId,
      streamMount: parsed.data.streamMount ?? saved.streamMount ?? '/stream.mp3',
      tokenTtlHours: parsed.data.tokenTtlHours ?? Math.round((saved.tokenTtlSeconds || DEFAULT_ALEXA_TOKEN_TTL_HOURS * 3600) / 3600),
    };
    return res.json(await testAlexaConnection(undefined, undefined, draft));
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Alexa connection test failed' });
  }
});

export { router };
