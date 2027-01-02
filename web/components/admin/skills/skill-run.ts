// What a Run now press says, read from POST /dj/skill's answer. The one reading
// of that answer, shared by the Skills page's Run now and the Dash's skill pads,
// because two copies had already drifted: the Dash called a held line silent.
//
// The route answers 200 in three shapes (routes/dj/on-air.ts, skills/_agent.ts
// runCapability):
// - queued and deferred: the line is written and waits for the next break (a
//   Run now on a pause-and-talk show). `aired` is false here too, so this is
//   read first: it is not a skill with nothing to say.
// - `aired: false` alone: the skill ran and had nothing usable to speak from
//   (#1412). Not a success, so it is an info toast, with the route's reason.
// - otherwise it went to air, with the line when the route sent one.

export interface SkillRunAnswer {
  spoken?: string | null;
  aired?: boolean;
  queued?: boolean;
  deferred?: boolean;
  reason?: string | null;
}

export interface SkillRunToast {
  tone: 'ok' | 'info';
  message: string;
}

export function skillRunToast(label: string, j: SkillRunAnswer): SkillRunToast {
  if (j.queued && j.deferred) {
    return { tone: 'ok', message: j.spoken ? `Queued for the next break: “${j.spoken}”` : `${label} queued for the next break` };
  }
  if (j.aired === false) {
    return { tone: 'info', message: `${label} stayed silent — ${j.reason || 'nothing usable to speak from'}` };
  }
  return { tone: 'ok', message: j.spoken ? `On air: “${j.spoken}”` : `${label} fired` };
}
