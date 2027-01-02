// Alexa reminders for a queued request: the offer, the listener's voice
// consent and the Connections permission handshake, creating the reminder,
// and deleting it when the request is cancelled or replaced.
// `reminderCreations` holds the creations still under way, so a cancellation
// waits for one to finish before it cleans up.

import { escapeXmlCharacters } from 'ask-sdk-core';
import { type RequestReminder } from '../broadcast/request-ledger.js';
import { etaSpeech, messages } from './experience.js';
import {
  REMINDER_PERMISSION,
  reminderClientFor,
  reminderEtaAllowed,
  reminderOffsetSeconds,
  type AlexaReminderClient,
} from './reminders.js';
import { type ListenerRequestStatus } from '../routes/request.js';
import {
  alexaRequestIdentity,
  inputLocale,
  policyAllows,
  policyDeniedResponse,
  requestSpeech,
  saveSessionAttributes,
  sessionAttributes,
} from './handler-kit.js';
import { defaultRuntime, type AlexaReminderPending, type AlexaRuntime } from './runtime.js';

type ReminderCreationState = {
  cancelled: boolean;
  alertToken?: string;
  deleted: boolean;
  done: Promise<void>;
  resolveDone: () => void;
};

const reminderCreations = new Map<string, ReminderCreationState>();
const REMINDER_CONSENT_TTL_MS = 15 * 60 * 1000;

function pendingReminder(input: any): AlexaReminderPending | null {
  const value = sessionAttributes(input).alexaReminderPending;
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<AlexaReminderPending>;
  if (typeof candidate.requestId !== 'string' || typeof candidate.identity !== 'string') return null;
  if (candidate.locale !== 'en-US' && candidate.locale !== 'en-IN' && candidate.locale !== 'hi-IN') return null;
  return {
    requestId: candidate.requestId,
    identity: candidate.identity,
    locale: candidate.locale,
    ...(typeof candidate.permissionToken === 'string' ? { permissionToken: candidate.permissionToken } : {}),
  };
}

function savePendingReminder(input: any, pending: AlexaReminderPending): void {
  const attributes = sessionAttributes(input);
  attributes.alexaReminderPending = pending;
  saveSessionAttributes(input, attributes);
}

function clearPendingReminder(input: any): void {
  const attributes = sessionAttributes(input);
  delete attributes.alexaReminderPending;
  saveSessionAttributes(input, attributes);
}

async function clearReminderConsentState(runtime: AlexaRuntime, pending: AlexaReminderPending): Promise<void> {
  if (!runtime.clearReminderConsent) return;
  try {
    await runtime.clearReminderConsent(pending.identity, pending.requestId);
  } catch (error) {
    console.error(`[alexa] reminder consent cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function pendingReminderForResponse(
  input: any,
  runtime: AlexaRuntime,
  permissionToken: string | undefined,
): Promise<AlexaReminderPending | null> {
  const sessionPending = pendingReminder(input);
  if (sessionPending?.permissionToken === permissionToken) return sessionPending;
  if (!permissionToken || !runtime.findReminderConsent) return sessionPending;
  const durable = await runtime.findReminderConsent(alexaRequestIdentity(input), permissionToken);
  if (!durable) return sessionPending;
  const restored: AlexaReminderPending = {
    requestId: durable.requestId,
    identity: durable.identity,
    locale: durable.locale,
    permissionToken: durable.permissionToken,
  };
  // Keep a retry in the current session (for example NOT_ANSWERED) working,
  // while the durable record remains the source of truth across the Alexa
  // Connections handoff that ended the original session.
  savePendingReminder(input, restored);
  return restored;
}

export function reminderStatus(runtime: AlexaRuntime, identity: string, requestId: string) {
  return runtime.requestStatus
    ? runtime.requestStatus(identity, requestId)
    : defaultRuntime().requestStatus!(identity, requestId);
}

function reminderClient(runtime: AlexaRuntime, input: any): AlexaReminderClient {
  return runtime.reminderClient || reminderClientFor(input);
}

export async function removeRequestReminder(
  input: any,
  runtime: AlexaRuntime,
  identity: string,
  status: ListenerRequestStatus | null,
): Promise<void> {
  const requestId = status?.requestId;
  if (!requestId) return;
  const creation = reminderCreations.get(requestId);
  if (creation) {
    creation.cancelled = true;
    await creation.done;
  }
  const alertToken = status?.reminder?.alertToken || creation?.alertToken;
  if (alertToken) {
    try {
      if (!creation?.deleted) {
        await reminderClient(runtime, input).delete(alertToken);
        if (creation) creation.deleted = true;
      }
      const cleared = runtime.clearReminder
        ? await runtime.clearReminder(identity, requestId)
        : await defaultRuntime().clearReminder!(identity, requestId);
      if (!cleared) console.error(`[alexa] reminder ledger cleanup found no record for ${requestId}`);
    } catch (error) {
      console.error(`[alexa] reminder cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await clearReminderConsentState(runtime, { requestId, identity, locale: inputLocale(input) as AlexaReminderPending['locale'] });
}

async function createPendingReminder(input: any, runtime: AlexaRuntime, pending: AlexaReminderPending) {
  const copy = messages(pending.locale);
  if (reminderCreations.has(pending.requestId)) return requestSpeech(input, copy.reminderAlreadySet);
  let resolveDone!: () => void;
  const state: ReminderCreationState = {
    cancelled: false,
    deleted: false,
    done: new Promise(resolve => { resolveDone = resolve; }),
    resolveDone: () => resolveDone(),
  };
  reminderCreations.set(pending.requestId, state);
  let created: { alertToken: string } | null = null;
  try {
    const client = reminderClient(runtime, input);
    const status = await reminderStatus(runtime, pending.identity, pending.requestId);
    if (!status || status.phase !== 'queued' || !status.track?.title || !reminderEtaAllowed(status.etaSeconds)) {
      await clearReminderConsentState(runtime, pending);
      clearPendingReminder(input);
      return requestSpeech(input, copy.reminderStale);
    }
    if (status.reminder?.alertToken) {
      await clearReminderConsentState(runtime, pending);
      clearPendingReminder(input);
      return requestSpeech(input, copy.reminderAlreadySet);
    }

    const offsetInSeconds = reminderOffsetSeconds(status.etaSeconds!);
    const createdAt = Date.now();
    const triggerAt = createdAt + offsetInSeconds * 1000;
    const reminderRequest = {
      requestTime: new Date(createdAt).toISOString(),
      trigger: { type: 'SCHEDULED_RELATIVE' as const, offsetInSeconds },
      alertInfo: {
        spokenInfo: {
          content: [{
            locale: pending.locale,
            text: pending.locale === 'hi-IN'
              ? `${status.track.title} की request जल्द बजने वाली है।`
              : `Your requested song ${status.track.title} is expected to play soon.`,
          }],
        },
      },
      pushNotification: { status: 'DISABLED' as const },
    };

    created = await client.create(reminderRequest);
    state.alertToken = created.alertToken;

    // Cancellation can happen while Alexa is creating the external reminder.
    // Re-read queue state before persisting the token so cancelled requests
    // cannot acquire a reminder after the cancellation cleanup raced us.
    const current = await reminderStatus(runtime, pending.identity, pending.requestId);
    if (state.cancelled || !current || current.phase !== 'queued' || !reminderEtaAllowed(current.etaSeconds) || current.reminder?.alertToken) {
      await client.delete(created.alertToken);
      state.deleted = true;
      await clearReminderConsentState(runtime, pending);
      clearPendingReminder(input);
      return requestSpeech(input, copy.reminderStale);
    }

    const reminder: RequestReminder = {
      alertToken: created.alertToken,
      createdAt,
      triggerAt,
      forecastSeconds: status.etaSeconds!,
      leadSeconds: 60,
    };
    const saved = runtime.saveReminder
      ? await runtime.saveReminder(pending.identity, pending.requestId, reminder)
      : await defaultRuntime().saveReminder!(pending.identity, pending.requestId, reminder);
    if (!saved) throw new Error('request reminder ownership check failed');
    await clearReminderConsentState(runtime, pending);
    clearPendingReminder(input);
    return requestSpeech(input, copy.reminderSet(escapeXmlCharacters(status.track.title)));
  } catch (error) {
    if (created && !state.deleted) {
      try { await reminderClient(runtime, input).delete(created.alertToken); } catch {}
      state.deleted = true;
    }
    console.error(`[alexa] reminder ledger save failed: ${error instanceof Error ? error.message : String(error)}`);
    await clearReminderConsentState(runtime, pending);
    clearPendingReminder(input);
    return requestSpeech(input, copy.reminderFailed);
  } finally {
    if (reminderCreations.get(pending.requestId) === state) reminderCreations.delete(pending.requestId);
    state.resolveDone();
  }
}

export async function requestReminderResponse(input: any, runtime: AlexaRuntime) {
  const copy = messages(inputLocale(input));
  const identity = alexaRequestIdentity(input);
  const status = runtime.latestRequestStatus
    ? await runtime.latestRequestStatus(identity)
    : await defaultRuntime().latestRequestStatus!(identity);
  if (!status) return requestSpeech(input, copy.reminderEmpty);
  if (status.phase === 'pending') return requestSpeech(input, copy.reminderPending);
  if (status.reminder?.alertToken) return requestSpeech(input, copy.reminderAlreadySet);
  if (status.phase !== 'queued' || !reminderEtaAllowed(status.etaSeconds) || !status.track?.title) {
    return requestSpeech(input, copy.reminderUnavailable);
  }
  const pending = {
    requestId: status.requestId!,
    identity,
    locale: inputLocale(input) as 'en-US' | 'en-IN' | 'hi-IN',
  };
  savePendingReminder(input, pending);
  return input.responseBuilder
    .speak(copy.reminderConfirm(
      escapeXmlCharacters(status.track.title),
      etaSpeech(status.etaSeconds, pending.locale) || 'soon',
    ))
    .reprompt(copy.reminderConfirm(escapeXmlCharacters(status.track.title), etaSpeech(status.etaSeconds, pending.locale) || 'soon'))
    .withShouldEndSession(false)
    .getResponse();
}

export async function reminderConfirmationResponse(input: any, runtime: AlexaRuntime, confirmed: boolean) {
  const pending = pendingReminder(input);
  if (!pending) return null;
  if (!policyAllows(input, runtime, 'request.reminder')) {
    await clearReminderConsentState(runtime, pending);
    clearPendingReminder(input);
    return policyDeniedResponse(input, runtime, 'request.reminder');
  }
  if (!confirmed) {
    clearPendingReminder(input);
    return requestSpeech(input, messages(pending.locale).reminderDenied);
  }
  const copy = messages(pending.locale);
  // Alexa's consentToken is the skill's global reminders permission. A
  // separate voice-consent response is required for every reminder, even
  // when that global token is already present.
  const permissionToken = pending.permissionToken || `request-reminder:${pending.requestId}`;
  const createdAt = Date.now();
  const consentSaved = runtime.saveReminderConsent
    ? await runtime.saveReminderConsent(pending.identity, pending.requestId, {
      permissionToken,
      locale: pending.locale,
      createdAt,
      expiresAt: createdAt + REMINDER_CONSENT_TTL_MS,
    })
    : true;
  if (!consentSaved) {
    clearPendingReminder(input);
    return requestSpeech(input, copy.reminderStale);
  }
  savePendingReminder(input, { ...pending, permissionToken });
  return input.responseBuilder
    .speak(copy.reminderPermission)
    .addDirective({
      type: 'Connections.SendRequest',
      name: 'AskFor',
      payload: {
        '@type': 'AskForPermissionsConsentRequest',
        '@version': '2',
        permissionScopes: [{ permissionScope: REMINDER_PERMISSION, consentLevel: 'ACCOUNT' }],
      },
      token: permissionToken,
    })
    // Alexa owns the follow-up consent conversation. Ending the skill session
    // here is required for the Connections.Response workflow to be delivered.
    .withShouldEndSession(true)
    .getResponse();
}

export async function reminderPermissionResponse(input: any, runtime: AlexaRuntime) {
  const responseToken = input.requestEnvelope?.request?.token;
  const pending = await pendingReminderForResponse(input, runtime, responseToken);
  if (!pending) return requestSpeech(input, messages(inputLocale(input)).reminderStale);
  if (!pending.permissionToken || responseToken !== pending.permissionToken) {
    console.error('[alexa] ignoring reminder permission response with an unexpected token');
    return requestSpeech(input, messages(pending.locale).reminderStale);
  }
  const body = input.requestEnvelope?.request?.payload || input.requestEnvelope?.request?.body || {};
  const scopes = Array.isArray(body.permissionScopes) ? body.permissionScopes : [body.permissionScopes];
  const scope = scopes.find((candidate: any) => candidate?.permissionScope === REMINDER_PERMISSION);
  // Alexa puts the consent result on the payload, alongside permissionScopes.
  // It is not a field on the individual scope object.
  const status = body.status;
  if (!scope) {
    await clearReminderConsentState(runtime, pending);
    clearPendingReminder(input);
    return requestSpeech(input, messages(pending.locale).reminderFailed);
  }
  if (status !== 'ACCEPTED') {
    if (status === 'NOT_ANSWERED') {
      return input.responseBuilder
        .speak(messages(pending.locale).reminderPermissionRetry)
        .reprompt(messages(pending.locale).reminderPermissionRetry)
        .withShouldEndSession(false)
        .getResponse();
    }
    await clearReminderConsentState(runtime, pending);
    clearPendingReminder(input);
    return requestSpeech(input, status === 'DENIED'
      ? messages(pending.locale).reminderDenied
      : messages(pending.locale).reminderFailed);
  }
  return createPendingReminder(input, runtime, pending);
}
