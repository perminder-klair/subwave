// The label a tag answer is stamped with when the primary answers: the
// tagging row's per-call model (schemas/llm-call-models.ts) when it names one,
// else the primary's own, as activeModelLabel() reads it.
import { activeModelLabel, primaryLeg } from '../../llm/provider.js';
import { TAG_CALL_KIND } from '../../schemas/llm-call-models.js';

export function tagModelLabel(): string {
  try { return primaryLeg(TAG_CALL_KIND).label; } catch { return activeModelLabel(); }
}
