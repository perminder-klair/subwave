// Failover timing policy: how long an agent attempt waits for a primary's
// first answer before a waiting backup takes the call. The mechanics live in
// failover.ts, retry.ts (withDeadline) and strategy/agent.ts; the number and
// the reasoning behind it live here, once.

// Share of the agent budget (settings.llm.agentTimeoutMs) a primary gets to
// return its FIRST generation when a backup is waiting. A primary that has
// said nothing by then is likely hung or dead (seen live: agent runs sat out
// the full deadline on a silent primary and never reached the backup), so the
// call goes to the backup, which still gets a fresh full budget. The cut moves
// only this call and marks nothing down: half a budget of silence can also be
// a cold local model loading or a long first thought (pure.ts
// isFirstAnswerCut), so the next call tries the primary again.
//
// The worst case grows with agentTimeoutMs. A silent primary costs 1.5
// budgets: 67.5 s at the 45 s default, inside the 75 s between the deadline
// pick (DRAIN_DEADLINE_SEC, 120 s before the track ends) and the hard drain
// (HARD_DEADLINE_SEC, 45 s); past 50 s of budget it no longer fits (135 s at
// 90 s). A primary that answered keeps its whole budget; if it still runs out,
// the call goes to the backup with a fresh budget too: 2 budgets, 90 s at the
// default and past the deadline pick's whole 120 s once the budget is over 60 s. The
// deadline pick may then lose its pair seam or land after the track ends; a
// late pick is still queued, never lost, with auto.m3u covering the gap.
// Equal to the native leg's share (strategy/agent.ts NATIVE_DEADLINE_SHARE),
// so a hung native call is cut once.
export const FIRST_ANSWER_SHARE = 0.5;

// A caller with a ceiling of its own can cap the call (djAgent `timeLeftMs`).
// A listener request keeps a catalogue reserve after the agent, and its
// ceiling cancels whatever still runs at it (a cancelled call never reaches
// the fallback), so its backup gets only the time left before that reserve,
// never a fresh budget. Below MIN_BACKUP_BUDGET_MS the backup is not sent and
// the call fails to the caller's fallback at once. 8 s is the least an agent
// leg can finish in: two model round trips (a discovery step and the answer,
// 2-3 s each on a hosted backup) and one library search (2 s, the figure the
// request route's catalogue reserve is measured on).
export const MIN_BACKUP_BUDGET_MS = 8_000;
let minBackupBudgetMs = MIN_BACKUP_BUDGET_MS;

// Whether a failover is worth sending, given the time the caller has left for
// it (undefined: no cap, the backup gets its own fresh budget).
export function backupWorthSending(timeLeftMs: number | undefined): boolean {
  return timeLeftMs === undefined || timeLeftMs >= minBackupBudgetMs;
}

// Test seam: a shorter floor, so a capped backup runs on a sub-second clock.
// A call without an argument restores MIN_BACKUP_BUDGET_MS.
export function setMinBackupBudgetForTest(ms?: number): void {
  minBackupBudgetMs = ms ?? MIN_BACKUP_BUDGET_MS;
}
