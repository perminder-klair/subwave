// The daily original-year run (#2681): the lookups that are due now, at most
// YEAR_JOB_LIMIT tracks, and nothing else: no walk, no LLM call, no embedding,
// no analysis. Spawned by broadcast/tagger.ts startYearLookups as the `years`
// mode of the one library-run slot, so it never runs beside a tag, analyse or
// Reconcile run and stops like them. What is due is original-year.dueYearIds,
// the same rule and the same daily cap those runs use, and every request goes
// through the lookup modules' own spacing. A track whose year moves has its
// text vector marked, and the next tag run re-embeds it.

import * as db from './library-db.js';
import * as settings from '../settings.js';
import * as embeddings from './embeddings.js';
import { applyWizardOverlay } from './tag-library/flags.js';
import { dueYearIds, runAlbumYearLookups, runYearLookups } from './original-year.js';
import { YEAR_JOB_LIMIT } from './year-job-policy.js';
import { acquireStandaloneLock, installPidfileCleanup } from './tagger-lock.js';
import { makeEventLogger } from './tagger-progress.js';

const logEvent = makeEventLogger('tag');

process.on('exit', () => {
  try { if (db.isOpen()) db.close(); } catch { /* best-effort */ }
});

async function main() {
  if (acquireStandaloneLock('years', process.argv.slice(2))) installPidfileCleanup();
  await applyWizardOverlay();
  await settings.load();
  await db.open({ embeddingDim: embeddings.resolveEmbeddingDim(), adoptStoredDim: true });
  const trackIds = dueYearIds({ limit: YEAR_JOB_LIMIT });
  const years = await runYearLookups(trackIds, { automatic: true });
  const albums = await runAlbumYearLookups({ limit: Math.max(0, YEAR_JOB_LIMIT - trackIds.length) });
  logEvent('info',
    `Original years: ${years.found} found, ${years.notFound} not found, ${years.errors} errors` +
    (albums.albums ? `; release groups: ${albums.found} found, ${albums.notFound} not found, ${albums.errors} errors` : ''));
  process.exit(0);
}

main().catch((err) => {
  console.error(`[error] original-year lookups failed: ${err?.message || err}`);
  process.exit(1);
});
