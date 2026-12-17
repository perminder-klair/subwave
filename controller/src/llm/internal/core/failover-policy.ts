// Failover timing policy: how long an agent attempt waits for a primary's
// first answer before a waiting backup takes the call. The mechanics live in
// failover.ts, retry.ts (withDeadline) and strategy/agent.ts; the number and
// the reasoning behind it live here, once.

// Share of the agent budget (settings.llm.agentTimeoutMs) a primary gets to
// return its FIRST generation when a backup is waiting. A primary that has
// said nothing by then is hung or dead (seen live: agent runs sat out the full
// deadline on a silent primary and never reached the backup), and the backup
// then still gets a fresh full budget: worst case 0.5 + 1 = 1.5 budgets (67.5 s
// at the 45 s default), inside the 75 s between the deadline pick
// (DRAIN_DEADLINE_SEC, 120 s before the track ends) and the hard drain
// (HARD_DEADLINE_SEC, 45 s). Equal to the native leg's share
// (strategy/agent.ts NATIVE_DEADLINE_SHARE), so a hung native call is cut once.
// A primary that answered keeps its whole budget; if it still runs out, the
// call goes to the backup with a fresh budget too (2 budgets, 90 s), which can
// cost the deadline pick its pair seam but still lands before the track ends.
export const FIRST_ANSWER_SHARE = 0.5;
