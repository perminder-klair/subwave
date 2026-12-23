// GET /stem-cache/usage: the stem cache's STORED size beside the budget
// in force, for the Settings budget field's "cache used" line and its warning
// when a new budget would make the next sweep delete stems, plus, while
// pick-time stems is on, how far over the budget the cache may run by design.
//
// Admin-only. Reads the usage snapshot and never walks the cache
// (`stemCache.storedUsage()`); `usage` is null until a sweep or an analysis
// pass has measured it once.

import { z } from 'zod';
import { queue } from '../broadcast/queue.js';
import { CleanupConflict, cleanupChoice, cleanupStyle, createStemCleanup } from '../music/stem-cache-cleanup.js';
import { Router } from 'express';
import { requireAdmin } from '../middleware/auth.js';
import * as settings from '../settings.js';
import * as stemCache from '../music/stem-cache.js';
import { designedOvershootBytes } from '../broadcast/pick-stems-policy.js';

export const router = Router();

router.get('/stem-cache/usage', requireAdmin, async (_req, res) => {
  let usage: stemCache.StoredUsage | null = null;
  try { usage = await stemCache.storedUsage(); } catch { /* reported as unmeasured */ }
  const budgetBytes = stemCache.budgetBytes();
  // With pick-time stems on, the cache runs over its budget between sweeps by
  // design (pick-stems-policy.ts): how far, so the budget field can say so
  // rather than warn. Off, the answer is unchanged.
  const pickTime = settings.get()?.transitions?.pickTimeStems === true && usage
    ? { pickTimeOvershootBytes: designedOvershootBytes(budgetBytes, usage.estTrackBytes) }
    : {};
  res.json({ usage, budgetBytes, ...pickTime });
});

const cleanup = createStemCleanup(() => new Set(
  [queue.current, ...(queue.current?.stemSeam ? [queue.history[0]] : []), ...queue.upcoming].flatMap(item => item?.track?.id ? [item.track.id] : []),
));
const previewBody = z.object({ style: cleanupStyle, choice: cleanupChoice });
const acknowledgeBody = z.object({ id: z.string().uuid(), acknowledgeIrreversible: z.literal(true) });
const applyBody = z.object({ id: z.string().uuid(), confirm: z.literal(true) });

router.post('/stem-cache/cleanup/preview', requireAdmin, async (req, res) => {
  const parsed = previewBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Choose a stem style and cleanup option.' }); return; }
  try {
    res.json(await cleanup.preview(parsed.data.style, parsed.data.choice));
  } catch (err) {
    res.status(err instanceof CleanupConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post('/stem-cache/cleanup/acknowledge', requireAdmin, async (req, res) => {
  const parsed = acknowledgeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Acknowledge permanent deletion for this dry run.' }); return; }
  try {
    await cleanup.acknowledge(parsed.data.id);
    res.json({ acknowledged: true });
  } catch (err) {
    res.status(err instanceof CleanupConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post('/stem-cache/cleanup/apply', requireAdmin, async (req, res) => {
  const parsed = applyBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Confirm deletion for this dry run.' }); return; }
  try {
    const result = await cleanup.apply(parsed.data.id);
    queue.log(result.error ? 'warn' : 'info',
      `Stem cache cleanup removed ${result.removed} entries (${result.freedBytes} bytes freed).${result.error ? ` ${result.error}` : ''}`);
    res.json(result);
  } catch (err) {
    res.status(err instanceof CleanupConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
