// What every Alexa intent handler shares: reading the request envelope (the
// locale, the listener's identity, the session attributes), the plain spoken
// replies, and the intent-policy gate that answers a disabled capability.

import { escapeXmlCharacters } from 'ask-sdk-core';
import { messages } from './experience.js';
import {
  decideAlexaCapability,
  normalizeAlexaIntentPolicy,
  type AlexaCapabilityId,
  type AlexaIntentPolicy,
} from './intent-policy.js';
import { alexaIdentityKey } from '../broadcast/request-ledger.js';
import type { AlexaRuntime } from './runtime.js';

export function inputLocale(input: any): string {
  return String(input.requestEnvelope?.request?.locale || 'en-IN');
}

export function helpResponse(input: any) {
  return input.responseBuilder
    .speak(messages(inputLocale(input)).help)
    .withShouldEndSession(false)
    .getResponse();
}

function policyFor(runtime: AlexaRuntime): AlexaIntentPolicy {
  return normalizeAlexaIntentPolicy(runtime.getSettings().intentPolicy);
}

export function policyDeniedResponse(input: any, runtime: AlexaRuntime, capability: AlexaCapabilityId): any {
  const intentName = String(input.requestEnvelope?.request?.intent?.name || input.requestEnvelope?.request?.type || 'unknown');
  const requestType = String(input.requestEnvelope?.request?.type || 'unknown');
  const locale = inputLocale(input);
  runtime.logPolicyDenial?.({ capability, intentName, requestType, locale });
  return requestSpeech(input, messages(locale).intentDisabled);
}

export function policyAllows(input: any, runtime: AlexaRuntime, capability: AlexaCapabilityId): boolean {
  return decideAlexaCapability(policyFor(runtime), capability).allowed;
}

export function alexaUserId(input: any): string {
  return String(
    input.requestEnvelope?.session?.user?.userId
      || input.requestEnvelope?.context?.System?.user?.userId
      || '',
  ).trim();
}

export function alexaPersonId(input: any): string {
  return String(
    input.requestEnvelope?.context?.System?.person?.personId
      || input.requestEnvelope?.session?.user?.personId
      || '',
  ).trim();
}

// Person IDs are stable for Alexa's person-aware requests. When Alexa does not
// provide one, keep the existing skill-scoped account fallback: the ledger
// stores only its salted, non-reversible identity key.
export function alexaRequestIdentity(input: any): string {
  const personId = alexaPersonId(input);
  return personId
    ? alexaIdentityKey(personId, 'person')
    : alexaIdentityKey(alexaUserId(input) || 'unknown');
}

export function requestSpeech(input: any, text: string) {
  return input.responseBuilder
    .speak(text)
    .withShouldEndSession(true)
    .getResponse();
}

export function dynamicSpeech(value: string | null | undefined, fallback: string): string {
  return value ? escapeXmlCharacters(value) : fallback;
}

export function sessionAttributes(input: any): Record<string, unknown> {
  return input.attributesManager?.getSessionAttributes?.() || {};
}

export function saveSessionAttributes(input: any, attributes: Record<string, unknown>): void {
  input.attributesManager?.setSessionAttributes?.(attributes);
}
