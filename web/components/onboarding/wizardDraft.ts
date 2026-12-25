// The wizard's answers across a page reload, in this tab's sessionStorage.
// Passwords and keys are never written: a step that had one typed is where the
// wizard opens again, to ask for it once more, rather than going on without it
// to a save that would leave the station silent.

import { draftDirty } from '../admin/music/sourceDraft';
import type { StepId, WizardData } from './useWizard';

const KEY = 'subwave-onboarding';

type Answers = Partial<Omit<WizardData, 'saved' | 'apiKeys' | 'personaVoices'>>;

export interface WizardDraft {
  v: 1;
  /** The page's query, so a draft is never taken for another run (`?rerun=1`). */
  at: string;
  /** Steps gone through with Next. Only their answers are kept: the others
   * still open on the station as it is saved. */
  answered: StepId[];
  /** Steps whose password or key has to be typed again. */
  retype: StepId[];
  step: StepId;
  reached: StepId;
  data: Answers;
}

/** The answered steps with a password or key typed in them. */
export function secretsTyped(data: WizardData, answered: readonly StepId[]): StepId[] {
  const typed: Record<StepId, boolean> = {
    dj: false,
    navidrome: data.music.mode === 'router'
      ? data.music.sources.some((s) => data.music.secretKeys.some((k) => !!s.config[k]))
      : !!data.navidrome.pass,
    llm: !!data.llm.apiKey,
    tts: !!data.tts.cloud.apiKey,
    review: false,
  };
  return answered.filter((s) => typed[s]);
}

/** What the answered steps hold, without passwords and keys. */
export function answersOf(data: WizardData, answered: readonly StepId[]): Answers {
  const { music, navidrome, llm, tts } = data;
  const has = (s: StepId) => answered.includes(s);
  return {
    ...(has('dj') ? { dj: data.dj, locationGuessed: true } : {}),
    ...(has('navidrome') ? {
      music: {
        ...music,
        saved: null,
        sources: music.sources.map((s) => ({
          ...s, config: Object.fromEntries(Object.entries(s.config).filter(([k]) => !music.secretKeys.includes(k))),
        })),
      },
      navidrome: { ...navidrome, pass: '' },
      navidromeTest: data.navidromeTest,
    } : {}),
    ...(has('llm') ? {
      llm: { ...llm, apiKey: '' },
      djBrainVoice: data.djBrainVoice,
      djBrainPlanVoice: data.djBrainPlanVoice,
      djLine: data.djLine,
    } : {}),
    ...(has('tts') ? { tts: { ...tts, cloud: { ...tts.cloud, apiKey: '' } } } : {}),
  };
}

/** The station as just read, with the answers given before the reload on top. */
export function withAnswers(data: WizardData, answers: Answers): WizardData {
  const { music, ...rest } = answers;
  if (!music) return { ...data, ...rest };
  const saved = data.music.saved;
  // Unchanged music stays the station's own, so the step still knows it is
  // what plays now (its "As it plays now" card).
  const same = !!saved && !draftDirty(saved, music.mode, music.merge, music.sources);
  return { ...data, ...rest, music: same ? data.music : { ...music, saved } };
}

/** Where to open again: the step the reload was on, or an earlier one that
 * needs its password or key again. */
export function reopenAt(draft: WizardDraft, steps: readonly StepId[]): { step: number; reached: number } {
  const retype = steps.findIndex((s) => draft.retype.includes(s));
  const cap = retype < 0 ? steps.length - 1 : retype;
  const at = (s: StepId) => Math.min(Math.max(steps.indexOf(s), 0), cap);
  return { step: at(draft.step), reached: at(draft.reached) };
}

export function readDraft(at: string): WizardDraft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as WizardDraft | null;
    return d?.v === 1 && d.at === at && d.answered.length > 0 ? d : null;
  } catch {
    return null; // Blocked storage, or not ours to read.
  }
}

export function writeDraft(draft: WizardDraft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch { /* blocked or full: a reload starts over */ }
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* blocked */ }
}
