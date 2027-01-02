// Listener requests from Alexa: a song (with a spoken choice when the
// catalogue finds several), a dedication, more like this or another by the
// artist, and the status, cancel and replace of the listener's latest request.
// The Yes and No intents answer a pending reminder offer first
// (alexa/reminder-flow.ts), then a song choice.

import { escapeXmlCharacters } from 'ask-sdk-core';
import { listenerRequestSchema } from '../schemas/request.js';
import { etaSpeech, messages, trackSpeech } from './experience.js';
import { type AlexaRequestCandidate } from './request-preview.js';
import { verifiedCandidateFor, verifiedRequestText } from './listener-features.js';
import { type ListenerRequestStatus } from '../routes/request.js';
import { cleanDedicationTarget } from '../util/request-guard.js';
import { isGenericDedicationSong } from './dedications.js';
import {
  alexaPersonId,
  alexaRequestIdentity,
  alexaUserId,
  dynamicSpeech,
  helpResponse,
  inputLocale,
  policyAllows,
  policyDeniedResponse,
  requestSpeech,
  saveSessionAttributes,
  sessionAttributes,
} from './handler-kit.js';
import {
  reminderConfirmationResponse,
  reminderStatus,
  removeRequestReminder,
} from './reminder-flow.js';
import {
  defaultRuntime,
  featureTrack,
  listenerFeatures,
  type AlexaRuntime,
  type AlexaSubmitResult,
  type AlexaTrack,
} from './runtime.js';

// Alexa expects the full skill response within about eight seconds. Keep room
// for the adapter, response serialization, and network time after this wait.
const ALEXA_QUEUE_ACK_WAIT_MS = 5_000;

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

export async function listenerFeatureRequestResponse(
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

export async function dedicationResponse(input: any, runtime: AlexaRuntime) {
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

export async function requestSongResponse(input: any, runtime: AlexaRuntime) {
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

export async function requestStatusResponse(input: any, runtime: AlexaRuntime) {
  const identity = alexaRequestIdentity(input);
  const status = runtime.latestRequestStatus
    ? await runtime.latestRequestStatus(identity)
    : await defaultRuntime().latestRequestStatus!(identity);
  return requestSpeech(
    input,
    statusSpeech(status, inputLocale(input)),
  );
}

export async function cancelRequestResponse(input: any, runtime: AlexaRuntime) {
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

export async function replaceRequestResponse(input: any, runtime: AlexaRuntime) {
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

export async function yesResponse(input: any, runtime: AlexaRuntime) {
  const reminder = await reminderConfirmationResponse(input, runtime, true);
  return reminder || confirmationResponse(input, runtime, true);
}

export async function noResponse(input: any, runtime: AlexaRuntime) {
  const reminder = await reminderConfirmationResponse(input, runtime, false);
  return reminder || confirmationResponse(input, runtime, false);
}
