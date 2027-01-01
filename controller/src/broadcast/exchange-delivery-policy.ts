// One wall-clock budget for a rendered co-hosted exchange. The generator may
// spend most of it; queueing a fresh render late is not a recovery.

export const EXCHANGE_COMPLETE_BUDGET_MS = 45_000;
export const PROGRAMME_INTRO_FIRST_VOICE_BUDGET_MS = 60_000;
export const PROGRAMME_INTRO_COMPLETE_BUDGET_MS = 120_000;
export const PROGRAMME_OUTRO_BUDGET_MS = 180_000;

export interface ExchangeDeliveryDeadline {
  triggeredAtMs: number;
  firstVoiceByMs: number;
  completeByMs: number;
}

export function exchangeDeliveryDeadline(
  kind: string,
  triggeredAtMs = Date.now(),
): ExchangeDeliveryDeadline {
  const firstVoiceBudgetMs = kind === 'programme-intro'
    ? PROGRAMME_INTRO_FIRST_VOICE_BUDGET_MS
    : kind === 'programme-outro'
      ? PROGRAMME_OUTRO_BUDGET_MS
      : EXCHANGE_COMPLETE_BUDGET_MS;
  const completeBudgetMs = kind === 'programme-outro'
    ? PROGRAMME_OUTRO_BUDGET_MS
    : kind === 'programme-intro'
      ? PROGRAMME_INTRO_COMPLETE_BUDGET_MS
      : EXCHANGE_COMPLETE_BUDGET_MS;
  return {
    triggeredAtMs,
    firstVoiceByMs: triggeredAtMs + firstVoiceBudgetMs,
    completeByMs: triggeredAtMs + completeBudgetMs,
  };
}

export function exchangeFirstVoiceInTime(
  deadline: ExchangeDeliveryDeadline,
  airInMs: number,
  nowMs = Date.now(),
): boolean {
  return nowMs + Math.max(0, airInMs) <= deadline.firstVoiceByMs;
}

export function exchangeCompletesInTime(
  deadline: ExchangeDeliveryDeadline,
  remainingWindowMs: number,
  nowMs = Date.now(),
): boolean {
  return nowMs + Math.max(0, remainingWindowMs) <= deadline.completeByMs;
}
