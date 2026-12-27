// Request bodies of the Library's Suspect BPM routes (routes/library/maintenance.ts).
// Each error names the request as a whole, the strings the tab has always shown.
import { z } from 'zod';

const BPM_SCOPE_ERROR = 'Invalid BPM scan scope.';
const BPM_SCAN_ERROR = 'Invalid BPM scan scope or mode.';
const BPM_DECISION_ERROR = 'Invalid BPM decision.';

// int() also bounds it to a safe integer.
const bpmScanLimit = (error: string) => z.number({ error }).int({ error }).min(0, { error });
// Track ids to scan; absent or null means the whole library up to `limit`.
const bpmScanIds = (error: string) => z.array(z.string({ error }).min(1, { error }), { error })
  .min(1, { error }).max(10000, { error }).nullish();

/** POST /library/suspect-bpm/availability. */
export const bpmAvailabilityBodySchema = z.preprocess(
  body => body ?? {},
  z.object({ limit: bpmScanLimit(BPM_SCOPE_ERROR), ids: bpmScanIds(BPM_SCOPE_ERROR) }, { error: BPM_SCOPE_ERROR }),
);
export type BpmAvailabilityBody = z.infer<typeof bpmAvailabilityBodySchema>;

/** POST /library/suspect-bpm/scan: a preview measures, an apply saves eligible previews. */
export const bpmScanBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    mode: z.enum(['upgrade', 'remeasure', 'preview', 'apply'], { error: BPM_SCAN_ERROR }),
    guardedIncreases: z.boolean().optional(),
    approvalToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    limit: bpmScanLimit(BPM_SCAN_ERROR),
    ids: bpmScanIds(BPM_SCAN_ERROR),
  }, { error: BPM_SCAN_ERROR }),
);
export type BpmScanBody = z.infer<typeof bpmScanBodySchema>;

const bpmPositive = z.number({ error: BPM_DECISION_ERROR }).positive({ error: BPM_DECISION_ERROR });
const bpmTrackId = z.string({ error: BPM_DECISION_ERROR }).min(1, { error: BPM_DECISION_ERROR });
// The preview token the tab was shown; null for a row without a preview.
const bpmPreviewToken = z.string({ error: BPM_DECISION_ERROR }).nullish();

/** Track also accepts an explicit BPM for an individual review. */
export const bpmTempoChoiceSchema = z.enum(['stored', 'proposed', 'half', 'double'], { error: BPM_DECISION_ERROR });
export const bpmTempoChoicesSchema = z.object({
  track: z.union([bpmTempoChoiceSchema, z.number().min(30).max(300)], { error: BPM_DECISION_ERROR }), head: bpmTempoChoiceSchema, tail: bpmTempoChoiceSchema,
}, { error: BPM_DECISION_ERROR });
export type BpmTempoChoices = z.infer<typeof bpmTempoChoicesSchema>;

/** POST /library/suspect-bpm/decision. `bpm` is the stored BPM the tab saw. */
export const bpmDecisionBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    accept: z.boolean({ error: BPM_DECISION_ERROR }),
    bpm: bpmPositive,
    proposed: bpmPositive,
    token: bpmPreviewToken,
    choices: bpmTempoChoicesSchema.optional(),
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmDecisionBody = z.infer<typeof bpmDecisionBodySchema>;

/** POST /library/suspect-bpm/undo. `releaseOnly` clears a stale decision without rewriting tempos. */
export const bpmUndoBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    bpm: bpmPositive,
    token: bpmPreviewToken,
    releaseOnly: z.boolean({ error: BPM_DECISION_ERROR }).optional(),
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmUndoBody = z.infer<typeof bpmUndoBodySchema>;

/** POST /library/suspect-bpm/hybrid: save one Hybrid suggestion as listed, or undo a saved one. */
export const bpmHybridBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    action: z.enum(['accept', 'undo'], { error: BPM_DECISION_ERROR }),
    basic: bpmPositive,
    proposed: bpmPositive,
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmHybridBody = z.infer<typeof bpmHybridBodySchema>;

export const bpmUndoScanSchema = z.object({ batch: z.string().uuid() });
export type BpmUndoScan = z.infer<typeof bpmUndoScanSchema>;
