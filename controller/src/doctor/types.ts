// The doctor's vocabulary: a finding's status, the closed set of one-click
// fixes a finding may offer, and the slice of settings the checks inspect.
//
// Part of the doctor/ split - see ../doctor.ts for the section runner.

// The one enum here that is not the doctor's own: `jingleRotate`'s vocabulary
// belongs to schemas/settings.ts, and respelling the union inline would be a
// third copy that the next value added to it would silently miss.
import type { JingleRotateOwner } from '../schemas/settings.js';

type Status = 'ok' | 'warn' | 'fail' | 'skip';

// Closed set of safe, already-implemented admin actions a finding may offer as a
// one-click remediation. The web panel maps each id → the matching POST route.
export type FixId =
  | 'refresh-playlist'
  | 'restart-mixer'
  | 'generate-jingles'
  | 'tag-library'
  | 'subsonic-reset';

export interface FixAction {
  id: FixId;
  label: string;
}

export interface Finding {
  label: string;
  status: Status;
  detail?: string;
  hint?: string;
  fix?: FixAction;
  /** True when the operator explicitly dismissed this warning (#2406). Only
   *  set on `warn` findings; excluded from active warning counts and badges. */
  dismissed?: boolean;
}

export interface DoctorSection {
  name: string;
  findings: Finding[];
}

export interface DoctorReport {
  t: string;
  sections: DoctorSection[];
  counts: { ok: number; warn: number; fail: number; skip: number };
}

interface ReviewPriority {
  title: string;
  severity: 'low' | 'med' | 'high';
  why: string;
  suggestedFix: string;
  // When set, the panel can render the matching one-click fix button right on
  // this priority. The panel still cross-checks it against the report's own
  // findings, so a stray/hallucinated id never surfaces a button.
  fixId?: FixId | null;
}

export interface DoctorReview {
  available: boolean;
  reason?: string; // why the review couldn't run (LLM offline / not configured)
  overall?: 'healthy' | 'attention' | 'critical';
  summary?: string;
  priorities?: ReviewPriority[];
}

// The performance-affecting slice of settings.get() the doctor inspects. All
// optional — settings.get() is untyped and any field may be absent — so every
// read is a safe `?.` access. Widened over time as new checks reference more.
export interface StationSettings {
  llm?: {
    pickerAgent?: boolean;
    trackSelection?: 'agentic' | 'shortlist';
    requestMatching?: 'agentic' | 'direct';
    segmentRuntime?: 'agentic' | 'direct';
    reasoning?: boolean;
    agentTimeoutMs?: number;
    provider?: string;
    numCtx?: number;
    maxOutputTokens?: number;
    requestWebResolve?: boolean;
    toolChoice?: string;
    exemptRequests?: boolean;
    pauseWhenEmpty?: boolean;
    noRepeatWindow?: number;
  };
  tts?: { defaultEngine?: string; byKind?: Record<string, string | undefined>; cloud?: { provider?: string } };
  // Only what the co-host rescue-voice check reads (#2029).
  personas?: Array<{ id?: string; name?: string; tts?: unknown; fallbackVoice?: unknown }>;
  shows?: Array<{ name?: string; personaId?: string; guestPersonaIds?: string[] }>;
  search?: { provider?: string };
  audio?: { embeddings?: boolean; vocalActivity?: boolean; stemCache?: boolean; stemCacheGb?: number };
  transitions?: {
    pairDrain?: boolean; stemBlends?: boolean; stemsEnabled?: boolean; stemsStyle?: string;
    newStyleStemBlends?: boolean; newStyleStemBeats?: boolean;
  };
  stream?: { opusEnabled?: boolean; flacEnabled?: boolean; aacEnabled?: boolean };
  archive?: { enabled?: boolean };
  crossfadeDuration?: number;
  jingleRatio?: number;
  jingleRotate?: JingleRotateOwner;
  maxTrackSeconds?: number;
  loudness?: { targetLufs?: number };
}


