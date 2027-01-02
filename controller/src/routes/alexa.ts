import express from 'express';
import { DefaultApiClient, SkillBuilders, escapeXmlCharacters } from 'ask-sdk-core';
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
import { listenerRequestSchema } from '../schemas/request.js';
import {
  etaSpeech,
  messages,
  trackSpeech,
} from '../alexa/experience.js';
import {
  alexaIntentGroups,
  defaultAlexaIntentPolicy,
  type AlexaCapabilityId,
} from '../alexa/intent-policy.js';
import { type AlexaRequestCandidate } from '../alexa/request-preview.js';
import {
  verifiedCandidateFor,
  verifiedRequestText,
} from '../alexa/listener-features.js';
import {
  type ListenerRequestStatus,
} from './request.js';
import { cleanDedicationTarget } from '../util/request-guard.js';
import { isGenericDedicationSong } from '../alexa/dedications.js';
import { configuredSiteUrl } from '../stations/identity.js';
import {
  defaultRuntime,
  listenerFeatures,
  featureTrack,
  type AlexaSubmitResult,
  type AlexaRuntime,
  type AlexaTrack,
} from '../alexa/runtime.js';
import {
  inputLocale,
  helpResponse,
  policyDeniedResponse,
  policyAllows,
  alexaUserId,
  alexaPersonId,
  alexaRequestIdentity,
  requestSpeech,
  dynamicSpeech,
  sessionAttributes,
  saveSessionAttributes,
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
import {
  reminderStatus,
  removeRequestReminder,
  requestReminderResponse,
  reminderConfirmationResponse,
  reminderPermissionResponse,
} from '../alexa/reminder-flow.js';

const router = express.Router();
// Alexa expects the full skill response within about eight seconds. Keep room
// for the adapter, response serialization, and network time after this wait.
const ALEXA_QUEUE_ACK_WAIT_MS = 5_000;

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

type QueueSubmissionWait =
  | { kind: 'terminal'; status: ListenerRequestStatus }
  | { kind: 'pending' }
  | { kind: 'error' };

async function completedQueueSubmission(result: AlexaSubmitResult): Promise<QueueSubmissionWait> {
  if (!result.accepted) return { kind: 'error' };
  if (!result.completion) return { kind: 'pending' };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<QueueSubmissionWait>(resolve => {
    timer = setTimeout(() => resolve({ kind: 'pending' }), ALEXA_QUEUE_ACK_WAIT_MS);
  });
  const completion: Promise<QueueSubmissionWait> = result.completion.then(
    status => ({ kind: 'terminal', status } as const),
    () => ({ kind: 'error' } as const),
  );
  try {
    return await Promise.race([completion, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function reachedQueue(status: ListenerRequestStatus | null): boolean {
  return status?.success === true
    && (status.phase === 'queued' || status.phase === 'playing' || status.phase === 'finished');
}

function isRequestCandidate(value: unknown): value is AlexaRequestCandidate {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AlexaRequestCandidate>;
  return typeof candidate.id === 'string'
    && typeof candidate.title === 'string'
    && typeof candidate.artist === 'string';
}

function requestCandidates(input: any): AlexaRequestCandidate[] {
  const candidates = sessionAttributes(input).alexaRequestCandidates;
  return Array.isArray(candidates) ? candidates.filter(isRequestCandidate).slice(0, 3) : [];
}

function clearRequestClarification(input: any): void {
  const attributes = sessionAttributes(input);
  delete attributes.alexaRequestCandidates;
  delete attributes.alexaRequestText;
  saveSessionAttributes(input, attributes);
}

function candidateTrack(candidate: AlexaRequestCandidate): AlexaTrack {
  return {
    id: candidate.id,
    title: candidate.title,
    artist: candidate.artist,
    album: candidate.album || null,
    artworkUrl: candidate.artworkUrl || null,
  };
}

function clarificationResponse(
  input: any,
  runtime: AlexaRuntime,
  candidate: AlexaRequestCandidate,
  remaining: AlexaRequestCandidate[],
) {
  const copy = messages(inputLocale(input));
  const attributes = sessionAttributes(input);
  attributes.alexaRequestCandidates = [candidate, ...remaining];
  saveSessionAttributes(input, attributes);
  const track = candidateTrack(candidate);
  const response = input.responseBuilder
    .speak(copy.candidate(trackSpeech(track)))
    .reprompt(copy.candidateReprompt)
    .withShouldEndSession(false);
  return response.getResponse();
}

async function listenerFeatureRequestResponse(
  input: any,
  runtime: AlexaRuntime,
  kind: 'moreLikeThis' | 'anotherByArtist',
) {
  const copy = messages(inputLocale(input));
  let result;
  try {
    result = kind === 'moreLikeThis'
      ? await listenerFeatures(runtime).moreLikeThis()
      : await listenerFeatures(runtime).anotherByArtist();
  } catch {
    return requestSpeech(input, copy.featureFailed);
  }
  if (result.kind === 'no-current') return requestSpeech(input, copy.noCurrent);
  if (result.kind === 'no-match') return requestSpeech(input, copy.featureNoMatch);

  const candidate = result.value;
  const userId = alexaUserId(input) || 'unknown';
  const personId = alexaPersonId(input) || undefined;
  const requestText = verifiedRequestText(candidate);
  const verified = verifiedCandidateFor(candidate);
  let submitted: AlexaSubmitResult;
  try {
    submitted = runtime.submitRequest
      ? await runtime.submitRequest({ text: requestText, userId, verifiedCandidate: verified, personId })
      : await defaultRuntime().submitRequest!({ text: requestText, userId, verifiedCandidate: verified, personId });
  } catch {
    return requestSpeech(input, copy.featureFailed);
  }
  if (!submitted.accepted) {
    return requestSpeech(input, dynamicSpeech(submitted.message || submitted.error, copy.featureFailed));
  }
  const finalResult = await completedQueueSubmission(submitted);
  if (finalResult.kind === 'pending') return requestSpeech(input, copy.submissionPending);
  if (finalResult.kind === 'error') return requestSpeech(input, copy.featureFailed);
  if (!reachedQueue(finalResult.status)) {
    return requestSpeech(input, dynamicSpeech(finalResult.status.message, copy.featureFailed));
  }
  return requestSpeech(
    input,
    kind === 'moreLikeThis'
      ? copy.moreLikeThis(trackSpeech(featureTrack(candidate)))
      : copy.anotherByArtist(escapeXmlCharacters(candidate.artist)),
  );
}

function dedicationDialogResponse(input: any, copy: ReturnType<typeof messages>) {
  const dialogState = input.requestEnvelope?.request?.dialogState;
  const requestText = String(input.requestEnvelope?.request?.intent?.slots?.requestText?.value || '').trim();
  const hasSong = Boolean(requestText) && !isGenericDedicationSong(requestText);
  const hasTarget = Boolean(input.requestEnvelope?.request?.intent?.slots?.dedicationTarget?.value);
  if (isGenericDedicationSong(requestText)) {
    return input.responseBuilder
      .speak(copy.dedicationPrompt)
      .addElicitSlotDirective('requestText')
      .withShouldEndSession(false)
      .getResponse();
  }
  if (dialogState && dialogState !== 'COMPLETED') {
    return input.responseBuilder.addDelegateDirective().getResponse();
  }
  if (!hasSong) {
    return input.responseBuilder
      .speak(copy.dedicationPrompt)
      .addElicitSlotDirective('requestText')
      .withShouldEndSession(false)
      .getResponse();
  }
  if (!hasTarget) {
    return input.responseBuilder
      .speak(copy.dedicationTargetPrompt)
      .addElicitSlotDirective('dedicationTarget')
      .withShouldEndSession(false)
      .getResponse();
  }
  return null;
}

async function dedicationResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  const delegated = dedicationDialogResponse(input, copy);
  if (delegated) return delegated;

  const requestText = String(input.requestEnvelope.request.intent?.slots?.requestText?.value || '').trim();
  const rawTarget = String(input.requestEnvelope.request.intent?.slots?.dedicationTarget?.value || '').trim();
  const target = cleanDedicationTarget(rawTarget);
  const parsed = listenerRequestSchema.safeParse({ text: requestText, name: '' });
  if (!parsed.success || !target) {
    return requestSpeech(input, !parsed.success ? copy.dedicationPrompt : copy.dedicationTargetPrompt);
  }
  const userId = alexaUserId(input) || 'unknown';
  const personId = alexaPersonId(input) || undefined;
  const dedication = { target, locale: inputLocale(input) as 'en-US' | 'en-IN' | 'hi-IN' };
  const result = runtime.submitRequest
    ? await runtime.submitRequest({ text: parsed.data.text, userId, personId, dedication })
    : await defaultRuntime().submitRequest!({ text: parsed.data.text, userId, personId, dedication });
  return requestSpeech(
    input,
    result.accepted ? copy.dedicationAccepted : dynamicSpeech(result.message || result.error, copy.dedicationFailed),
  );
}

async function requestSongResponse(input: any, runtime: AlexaRuntime) {
  const rawText = String(input.requestEnvelope.request.intent?.slots?.requestText?.value || '').trim();
  const parsed = listenerRequestSchema.safeParse({ text: rawText, name: '' });
  const copy = messages(inputLocale(input));
  clearRequestClarification(input);
  if (!parsed.success) {
    return requestSpeech(input, copy.requestPrompt);
  }
  if (runtime.previewRequest) {
    try {
      const candidates = await runtime.previewRequest(parsed.data.text);
      if (candidates.length > 1) {
        return clarificationResponse(input, runtime, candidates[0], candidates.slice(1));
      }
    } catch {
      // Preview is an optional voice convenience. The normal request pipeline
      // remains authoritative when the catalogue search is unavailable.
    }
  }
  const userId = alexaUserId(input) || 'unknown';
  const personId = alexaPersonId(input) || undefined;
  const result = runtime.submitRequest
    ? await runtime.submitRequest({ text: parsed.data.text, userId, personId })
    : await defaultRuntime().submitRequest!({ text: parsed.data.text, userId, personId });
  if (result.accepted) {
    return requestSpeech(input, copy.requestAccepted);
  }
  return requestSpeech(input, dynamicSpeech(result.message || result.error, copy.requestFailed));
}

async function confirmationResponse(input: any, runtime: AlexaRuntime, confirmed: boolean) {
  const candidates = requestCandidates(input);
  if (!candidates.length) return helpResponse(input);
  if (!policyAllows(input, runtime, 'request.song')) {
    clearRequestClarification(input);
    return policyDeniedResponse(input, runtime, 'request.song');
  }
  const copy = messages(inputLocale(input));
  if (!confirmed) {
    const [, ...remaining] = candidates;
    if (!remaining.length) {
      clearRequestClarification(input);
      return requestSpeech(input, copy.candidateNo);
    }
    const [next, ...rest] = remaining;
    return clarificationResponse(input, runtime, next, rest);
  }

  const selected = candidates[0];
  clearRequestClarification(input);
  const userId = alexaUserId(input) || 'unknown';
  const personId = alexaPersonId(input) || undefined;
  const text = `play "${selected.title}" by "${selected.artist}"`;
  const verifiedCandidate = verifiedCandidateFor(selected);
  const result = runtime.submitRequest
    ? await runtime.submitRequest!({ text, userId, personId, verifiedCandidate })
    : await defaultRuntime().submitRequest!({ text, userId, personId, verifiedCandidate });
  if (!result.accepted) {
    return requestSpeech(input, dynamicSpeech(result.message || result.error, copy.requestFailed));
  }
  const finalResult = await completedQueueSubmission(result);
  if (finalResult.kind === 'pending') return requestSpeech(input, copy.submissionPending);
  if (finalResult.kind === 'error') return requestSpeech(input, copy.requestFailed);
  if (!reachedQueue(finalResult.status)) {
    return requestSpeech(input, dynamicSpeech(finalResult.status.message, copy.requestFailed));
  }
  return requestSpeech(input, copy.requestAccepted);
}

function statusSpeech(status: ListenerRequestStatus | null, locale?: string | null): string {
  const copy = messages(locale);
  if (!status) return copy.statusEmpty;
  const title = status.track?.title ? ` for ${escapeXmlCharacters(status.track.title)}` : '';
  const trackTitle = dynamicSpeech(status.track?.title, 'your song');
  switch (status.phase) {
    case 'queued':
      return copy.requestQueued(
        trackTitle,
        status.queuePosition ?? null,
        etaSpeech(status.etaSeconds, locale),
      );
    case 'playing':
      return copy.requestPlaying(trackTitle);
    case 'finished':
      return copy.requestFinished(trackTitle);
    case 'cancelled':
      return copy.requestCancelled(trackTitle);
    case 'interrupted':
      return copy.requestInterrupted;
    case 'failed':
      return dynamicSpeech(status.message, copy.requestFailedStatus);
    case 'resolved':
      return status.ack ? dynamicSpeech(status.ack, copy.requestFailedStatus) : copy.requestResolved(title);
    case 'pending':
    default:
      return copy.requestPending;
  }
}

async function requestStatusResponse(input: any, runtime: AlexaRuntime) {
  const identity = alexaRequestIdentity(input);
  const status = runtime.latestRequestStatus
    ? await runtime.latestRequestStatus(identity)
    : await defaultRuntime().latestRequestStatus!(identity);
  return requestSpeech(
    input,
    statusSpeech(status, inputLocale(input)),
  );
}

async function cancelRequestResponse(input: any, runtime: AlexaRuntime) {
  const identity = alexaRequestIdentity(input);
  const before = runtime.latestRequestStatus
    ? await runtime.latestRequestStatus(identity)
    : await defaultRuntime().latestRequestStatus!(identity);
  const status = runtime.cancelRequest
    ? await runtime.cancelRequest(identity)
    : await defaultRuntime().cancelRequest!(identity);
  const copy = messages(inputLocale(input));
  if (!status) return requestSpeech(input, copy.cancelEmpty);
  if (status.phase === 'cancelled') {
    await removeRequestReminder(input, runtime, identity, before);
    return requestSpeech(input, copy.cancelSuccess(dynamicSpeech(status.track?.title, 'song')));
  }
  return requestSpeech(input, copy.cancelTooLate);
}

async function replaceRequestResponse(input: any, runtime: AlexaRuntime) {
  const rawText = String(input.requestEnvelope.request.intent?.slots?.requestText?.value || '').trim();
  const parsed = listenerRequestSchema.safeParse({ text: rawText, name: '' });
  const copy = messages(inputLocale(input));
  if (!parsed.success) return requestSpeech(input, copy.replacePrompt);
  const identity = alexaRequestIdentity(input);
  const before = runtime.latestRequestStatus
    ? await runtime.latestRequestStatus(identity)
    : await defaultRuntime().latestRequestStatus!(identity);
  const result = runtime.replaceRequest
    ? await runtime.replaceRequest(identity, parsed.data.text)
    : await defaultRuntime().replaceRequest!(identity, parsed.data.text);
  if (before?.requestId) {
    const after = result.accepted ? null : await reminderStatus(runtime, identity, before.requestId);
    if (result.accepted || after?.phase === 'cancelled') {
      await removeRequestReminder(input, runtime, identity, before);
    }
  }
  return requestSpeech(
    input,
    result.accepted ? copy.replaceAccepted : dynamicSpeech(result.message || result.error, copy.requestFailed),
  );
}

async function yesResponse(input: any, runtime: AlexaRuntime) {
  const reminder = await reminderConfirmationResponse(input, runtime, true);
  return reminder || confirmationResponse(input, runtime, true);
}

async function noResponse(input: any, runtime: AlexaRuntime) {
  const reminder = await reminderConfirmationResponse(input, runtime, false);
  return reminder || confirmationResponse(input, runtime, false);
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
