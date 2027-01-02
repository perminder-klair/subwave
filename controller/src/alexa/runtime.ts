// What the Alexa skill reads from and asks of the station (AlexaRuntime), and
// the live implementation, defaultRuntime(): settings, the queue and the
// listener-request pipeline in routes/request.ts. The tests pass their own.

import * as settings from '../settings.js';
import { getStreamStatus } from '../broadcast/listeners.js';
import { queue } from '../broadcast/queue.js';
import { alexaStreamUrl, effectiveAlexaStreamMount } from './stream.js';
import { DEFAULT_ALEXA_TOKEN_TTL_HOURS } from './token.js';
import { alexaIdentityKey } from '../broadcast/request-ledger.js';
import { type RequestReminder, type RequestReminderConsent } from '../broadcast/request-ledger.js';
import { type AlexaPresentationTrack } from './experience.js';
import {
  normalizeAlexaIntentPolicy,
  type AlexaCapabilityId,
  type AlexaIntentPolicy,
} from './intent-policy.js';
import { previewAlexaRequest, type AlexaRequestCandidate } from './request-preview.js';
import {
  createAlexaListenerFeatureService,
  type AlexaListenerFeatureService,
  type AlexaListenerTrack,
  type AlexaVerifiedCandidate,
} from './listener-features.js';
import {
  getLatestAlexaRequestStatus,
  getAlexaRequestStatus,
  saveAlexaRequestReminder,
  clearAlexaRequestReminder,
  saveAlexaReminderConsent,
  getAlexaReminderConsent,
  clearAlexaReminderConsent,
  cancelLatestAlexaRequest,
  replaceLatestAlexaRequest,
  submitListenerRequest,
  type ListenerRequestStatus,
} from '../routes/request.js';
import { type AlexaReminderClient } from './reminders.js';
import { logEvent } from '../observability/events.js';
import { configuredSiteUrl } from '../stations/identity.js';

export type AlexaSubmitResult = {
  accepted: true;
  statusCode: 202;
  requestId: string;
  status: 'pending';
  completion?: Promise<ListenerRequestStatus>;
} | {
  accepted: false;
  statusCode: number;
  message?: string;
  error?: string;
  retryAfter?: number;
};

export interface AlexaRuntime {
  getSettings: () => {
    enabled: boolean;
    skillId: string;
    station: string;
    streamUrl: string;
    streamMount?: string;
    listenerAuth?: boolean;
    listenerPassword?: string;
    tokenTtlSeconds?: number;
    privatePlayer?: boolean;
    intentPolicy?: AlexaIntentPolicy;
  };
  isStreamOnline: () => boolean;
  nowPlaying?: () => Promise<AlexaTrack | null> | AlexaTrack | null;
  upcoming?: () => Promise<AlexaTrack[]> | AlexaTrack[];
  previous?: () => Promise<AlexaTrack | null> | AlexaTrack | null;
  submitRequest?: (input: {
    text: string;
    userId: string;
    verifiedCandidate?: AlexaVerifiedCandidate;
    personId?: string;
    dedication?: { target: string; locale: 'en-US' | 'en-IN' | 'hi-IN' };
  }) => Promise<AlexaSubmitResult>;
  latestRequestStatus?: (identity: string) => Promise<ListenerRequestStatus | null>;
  requestStatus?: (identity: string, requestId: string) => Promise<ListenerRequestStatus | null>;
  saveReminder?: (identity: string, requestId: string, reminder: RequestReminder) => Promise<ListenerRequestStatus | null>;
  clearReminder?: (identity: string, requestId: string) => Promise<boolean>;
  saveReminderConsent?: (identity: string, requestId: string, consent: RequestReminderConsent) => Promise<boolean>;
  findReminderConsent?: (identity: string, permissionToken: string) => Promise<AlexaReminderPending | null>;
  clearReminderConsent?: (identity: string, requestId: string) => Promise<boolean>;
  reminderClient?: AlexaReminderClient;
  cancelRequest?: (identity: string) => Promise<ListenerRequestStatus | null>;
  replaceRequest?: (identity: string, text: string) => Promise<AlexaSubmitResult>;
  previewRequest?: (text: string) => Promise<AlexaRequestCandidate[]>;
  listenerFeatures?: AlexaListenerFeatureService;
  logPolicyDenial?: (event: {
    capability: AlexaCapabilityId;
    intentName: string;
    requestType: string;
    locale: string;
  }) => void;
}

export interface AlexaTrack extends AlexaPresentationTrack {
  title: string;
  artist: string;
}

export type AlexaReminderPending = {
  requestId: string;
  identity: string;
  locale: 'en-US' | 'en-IN' | 'hi-IN';
  permissionToken?: string;
};

export function defaultRuntime(): AlexaRuntime {
  const siteUrl = configuredSiteUrl();
  const toAlexaTrack = (track: any): AlexaTrack | null => {
    const title = String(track?.title || '').trim();
    const artist = String(track?.artist || '').trim();
    if (!title || !artist) return null;
    const id = String(track?.id || track?.subsonic_id || '').trim() || null;
    return {
      id,
      title,
      artist,
      album: String(track?.album || '').trim() || null,
      artworkUrl: id && siteUrl ? `${siteUrl}/cover/${encodeURIComponent(id)}` : null,
    };
  };
  return {
    getSettings: () => {
      const current = settings.get();
      const streamMount = effectiveAlexaStreamMount(current.alexa?.streamMount, current.stream);
      return {
        enabled: current.alexa?.enabled === true,
        skillId: typeof current.alexa?.skillId === 'string' ? current.alexa.skillId : '',
        station: current.station || 'SUB/WAVE',
        streamMount,
        streamUrl: alexaStreamUrl(siteUrl, streamMount),
        listenerAuth: current.privacy?.listenerAuth === true,
        listenerPassword: current.privacy?.password || '',
        privatePlayer: current.privacy?.privatePlayer === true,
        tokenTtlSeconds: (current.alexa?.tokenTtlHours || DEFAULT_ALEXA_TOKEN_TTL_HOURS) * 3600,
        intentPolicy: normalizeAlexaIntentPolicy(current.alexa?.intentPolicy),
      };
    },
    isStreamOnline: () => getStreamStatus().online,
    nowPlaying: async () => {
      const track = await queue.getNowPlaying();
      return toAlexaTrack(track);
    },
    upcoming: () => queue.upcoming
      .map(item => toAlexaTrack(item.track))
      .filter((track): track is AlexaTrack => track !== null),
    previous: () => toAlexaTrack(queue.history[0]?.track),
    submitRequest: ({ text, userId, verifiedCandidate, personId, dedication }) => {
      const identity = personId
        ? alexaIdentityKey(personId, 'person')
        : alexaIdentityKey(userId || 'unknown');
      return submitListenerRequest({
        text,
        name: '',
        ip: `alexa:${identity}`,
        source: 'alexa',
        alexaIdentity: identity,
        verifiedCandidate,
        dedication,
      }).then(result => result.accepted
        ? {
          accepted: true,
          statusCode: 202 as const,
          requestId: result.requestId,
          status: 'pending' as const,
          completion: result.completion,
        }
        : result);
    },
    latestRequestStatus: async identity => getLatestAlexaRequestStatus(identity),
    requestStatus: async (identity, requestId) => getAlexaRequestStatus(identity, requestId),
    saveReminder: (identity, requestId, reminder) => saveAlexaRequestReminder(identity, requestId, reminder),
    clearReminder: (identity, requestId) => clearAlexaRequestReminder(identity, requestId),
    saveReminderConsent: (identity, requestId, consent) => saveAlexaReminderConsent(identity, requestId, consent),
    findReminderConsent: (identity, permissionToken) => getAlexaReminderConsent(identity, permissionToken),
    clearReminderConsent: (identity, requestId) => clearAlexaReminderConsent(identity, requestId),
    cancelRequest: identity => cancelLatestAlexaRequest(identity),
    replaceRequest: (identity, text) => replaceLatestAlexaRequest(identity, text).then(result => result.accepted
      ? { accepted: true, statusCode: 202 as const, requestId: result.requestId, status: 'pending' as const }
      : result),
    previewRequest: previewAlexaRequest,
    listenerFeatures: createAlexaListenerFeatureService(),
    logPolicyDenial: ({ capability, intentName, requestType, locale }) => {
      queue.log('alexa-policy', `denied ${intentName} (${capability})`, {
        capability,
        intentName,
        requestType,
        locale,
      });
      logEvent('alexa.intent.denied', { capability, intentName, requestType, locale });
    },
  };
}

export function listenerFeatures(runtime: AlexaRuntime): AlexaListenerFeatureService {
  return runtime.listenerFeatures || createAlexaListenerFeatureService();
}

export function featureTrack(track: AlexaListenerTrack): AlexaTrack {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    artworkUrl: track.artworkUrl || null,
  };
}
