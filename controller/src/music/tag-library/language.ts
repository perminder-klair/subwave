// Independent library language pass. It is intentionally separate from mood
// tagging: a fully mood-tagged library can still have unresolved languages,
// and language tags never feed the existing mood embedding graph.

import * as db from '../library-db.js';
import * as subsonic from '../subsonic.js';
import * as musicbrainz from '../musicbrainz.js';
import * as settings from '../../settings.js';
import * as budget from '../../broadcast/dj-budget.js';
import { searchReady } from '../../skills/web-search.js';
import { reportProgress } from '../tagger-progress.js';
import { logEvent } from './log.js';
import { resolveWebLanguageEvidence } from '../language-evidence.js';
import { isInstrumental } from '../lyric-vocal.js';
import { lrclibEvidence } from './lrclib-evidence.js';
import {
  detectLocalLanguage,
  detectWithAi,
  languageFromLyricsTag,
  sampleLyrics,
  unknownLanguage,
  LANGUAGE_BATCH_MAX,
  LANGUAGE_LYRIC_SAMPLE_MIN,
  LANGUAGE_TAG_CONTRACT_VERSION,
  type LanguageDecision,
} from '../language-tagger.js';

interface PendingAi { id: string; sample: string; fromLrclib: boolean }

const LRCLIB_MAX_CONSECUTIVE_ERRORS = 3;

function explicitWebDecision(evidence: Awaited<ReturnType<typeof resolveWebLanguageEvidence>>, allowInstrumental: boolean): LanguageDecision | null {
  if (evidence.instrumental) return allowInstrumental
    ? { primaryLanguage: null, languages: [], mode: 'instrumental', source: 'consensus', confidence: 'medium' }
    : null;
  if (!evidence.languages.length) return null;
  return {
    primaryLanguage: evidence.languages[0] ?? null,
    languages: evidence.languages,
    mode: evidence.languages.length > 1 ? 'mixed' : 'single',
    source: 'consensus',
    confidence: 'medium',
  };
}

function write(id: string, decision: LanguageDecision): void {
  db.upsertTrackLanguage(id, {
    ...decision,
    contractVersion: LANGUAGE_TAG_CONTRACT_VERSION,
    model: decision.model ?? null,
  });
}

export async function phaseLanguage(ids: string[], retry: boolean): Promise<void> {
  if (!ids.length) {
    logEvent('info', retry
      ? 'Language tagging skipped — no automatic language results need re-checking'
      : 'Language tagging skipped — all tracks already have language results');
    return;
  }
  if (retry) musicbrainz.clearLanguageCache();
  const enrichCfg = settings.get().embedding.enrichment as ReturnType<typeof settings.get>['embedding']['enrichment'] & {
    musicBrainzLanguage?: boolean;
    languageAiFallback?: boolean;
  };
  const mbEnabled = enrichCfg.musicBrainzLanguage !== false;
  const lyricsEnabled = enrichCfg.lyrics !== false;
  const aiEnabled = enrichCfg.languageAiFallback !== false;
  const lrclibEnabled = lyricsEnabled && enrichCfg.lrclibLanguage === true;
  const lrclibCounts = { cachedHits: 0, hits: 0, cachedMisses: 0, misses: 0, errors: 0, resolved: 0 };
  let lrclibErrorStreak = 0;
  const pending: PendingAi[] = [];
  let completed = 0;
  let automatic = 0;
  let aiTagged = 0;
  let unknown = 0;
  let deferred = 0;

  logEvent(
    'info',
    `Detecting languages for ${ids.length.toLocaleString('en-GB')} tracks ` +
      `(lyrics/local evidence → MusicBrainz → ${lrclibEnabled ? 'LRCLIB → ' : ''}web evidence → ${aiEnabled ? 'AI fallback' : 'no AI fallback'})${retry ? ' · re-checking automatic results' : ''}`,
  );
  reportProgress({ phase: 'language', label: 'Tagging languages', done: 0, total: ids.length });

  const reportLanguageProgress = () => {
    console.log(
      `[tag] language-tagged ${completed}/${ids.length} ` +
        `(automatic: ${automatic}, AI: ${aiTagged}, unknown: ${unknown})`,
    );
    reportProgress({ phase: 'language', label: 'Tagging languages', done: completed, total: ids.length });
  };
  const tryExplicitWebFallback = async (item: PendingAi): Promise<boolean> => {
    if (!item.fromLrclib || !searchReady()) return false;
    const track = db.getTrack(item.id);
    if (!track || track.language?.source === 'manual') return false;
    const decision = explicitWebDecision(await resolveWebLanguageEvidence(track), false);
    if (!decision) return false;
    write(item.id, decision);
    automatic += 1;
    return true;
  };
  for (const id of ids) {
    const track = db.getTrack(id);
    if (!track || track.language?.source === 'manual') {
      completed += 1;
      if (completed % 25 === 0) reportLanguageProgress();
      continue;
    }
    let evidence: { text: string; taggedLanguage: string | null } | null = null;
    // The enrichment phase already fetched and persisted the lyric excerpt.
    // Reuse it on the normal pipeline pass, but refresh the evidence seam when
    // an enriched row has no provider language metadata yet.
    if (lyricsEnabled && (!track.enrichedAt || !track.lyricLanguage)) {
      try { evidence = await subsonic.getLyricsEvidence(id); } catch { /* best effort */ }
    }
    const storedSample = sampleLyrics(track.lyricExcerpt);
    const liveSample = sampleLyrics(evidence?.text);
    const sample = storedSample.length >= liveSample.length ? storedSample : liveSample;
    let decision = languageFromLyricsTag(track.lyricLanguage ?? evidence?.taggedLanguage);
    if (!decision) decision = detectLocalLanguage(sample);
    if (decision && decision.confidence !== 'review') {
      write(id, decision);
      automatic += 1;
    } else {
      if (mbEnabled && track.musicBrainzId) {
        const codes = await musicbrainz.lookupLanguagesByRecordingMbid(track.musicBrainzId);
        if (codes.length) {
          write(id, {
            primaryLanguage: codes[0] ?? null,
            languages: codes,
            mode: codes.length > 1 ? 'mixed' : 'single',
            source: 'musicbrainz',
            confidence: 'high',
          });
          automatic += 1;
          completed += 1;
          if (completed % 25 === 0) reportLanguageProgress();
          continue;
        }
      }
      let aiSample = sample;
      let fromLrclib = false;
      if (lyricsEnabled && aiSample.length < LANGUAGE_LYRIC_SAMPLE_MIN) {
        const external = await lrclibEvidence(track, {
          allowLookup: lrclibEnabled && lrclibErrorStreak < LRCLIB_MAX_CONSECUTIVE_ERRORS,
        });
        if (external.status === 'hit') lrclibCounts.hits += 1;
        if (external.status === 'cached-hit') lrclibCounts.cachedHits += 1;
        if (external.status === 'miss') lrclibCounts.misses += 1;
        if (external.status === 'cached-miss') lrclibCounts.cachedMisses += 1;
        if (external.status === 'hit' || external.status === 'miss') lrclibErrorStreak = 0;
        if (external.status === 'error') {
          lrclibCounts.errors += 1;
          lrclibErrorStreak += 1;
          if (lrclibErrorStreak === LRCLIB_MAX_CONSECUTIVE_ERRORS) {
            logEvent('warning', 'LRCLIB lookups paused for this run after repeated provider errors');
          }
        }
        if (external.instrumental && !sample && isInstrumental(track) !== false
          && !track.language?.languages.length) {
          write(id, { primaryLanguage: null, languages: [], mode: 'instrumental', source: 'lrclib', confidence: 'medium' });
          lrclibCounts.resolved += 1;
          automatic += 1;
          completed += 1;
          if (completed % 25 === 0) reportLanguageProgress();
          continue;
        }
        if (external.sample.length > aiSample.length) {
          aiSample = external.sample;
          fromLrclib = true;
        }
      }
      // The configured web provider is a discovery fallback only. It is used
      // when the local lyric excerpt is too short, and its result must first
      // prove the exact title and artist before any text reaches the AI.
      if ((aiSample.length < LANGUAGE_LYRIC_SAMPLE_MIN || (fromLrclib && !aiEnabled)) && searchReady()) {
        const webEvidence = await resolveWebLanguageEvidence(track);
        const webDecision = explicitWebDecision(webEvidence, !fromLrclib);
        if (webDecision) {
          write(id, webDecision);
          automatic += 1;
          completed += 1;
          if (completed % 25 === 0) reportLanguageProgress();
          continue;
        }
        const webSample = sampleLyrics(webEvidence.text);
        if (webSample.length > aiSample.length) {
          aiSample = webSample;
          fromLrclib = false;
        }
      }
      if (aiEnabled && aiSample.length >= LANGUAGE_LYRIC_SAMPLE_MIN) {
        pending.push({ id, sample: aiSample, fromLrclib });
        continue;
      } else {
        // A review-level local guess is not reliable enough to expose as a
        // language filter or request constraint. Keep it unknown when there is
        // no exact MusicBrainz evidence and no AI fallback available.
        write(id, decision && decision.confidence !== 'review' ? decision : unknownLanguage('local'));
        unknown += 1;
      }
    }
    completed += 1;
    if (completed % 25 === 0) reportLanguageProgress();
  }

  for (let i = 0; i < pending.length; i += LANGUAGE_BATCH_MAX) {
    const batch = pending.slice(i, i + LANGUAGE_BATCH_MAX);
    if (!budget.requestsAllowed() || !budget.optionalSegmentsAllowed()) {
      logEvent('warning', `Language AI fallback skipped for ${batch.length} track(s): daily LLM budget exhausted`);
      for (const item of batch) {
        if (await tryExplicitWebFallback(item)) continue;
        db.deferAutomaticTrackLanguage(item.id);
        deferred += 1;
      }
      completed += batch.length;
      reportLanguageProgress();
      continue;
    }
    let decisions: LanguageDecision[];
    try {
      decisions = await detectWithAi(batch.map(x => x.sample));
    } catch {
      logEvent('warning', `Language AI fallback failed for ${batch.length} track(s)`);
      // Clear the checked timestamp. A provider outage is not evidence of an
      // unknown language and must remain retryable on the next normal run
      // rather than hiding a whole batch permanently.
      for (const item of batch) {
        if (await tryExplicitWebFallback(item)) continue;
        db.deferAutomaticTrackLanguage(item.id);
        deferred += 1;
      }
      completed += batch.length;
      reportLanguageProgress();
      continue;
    }
    for (const [index, decision] of decisions.entries()) {
      const item = batch[index];
      if (!item) continue;
      const uncertain = decision.confidence === 'review' || decision.mode === 'instrumental';
      const accepted = item.fromLrclib && uncertain ? unknownLanguage(decision.source) : decision;
      if (accepted.mode === 'unknown' && await tryExplicitWebFallback(item)) continue;
      write(item.id, accepted);
      if (accepted.mode === 'unknown') unknown += 1;
      else {
        aiTagged += 1;
        if (item.fromLrclib) lrclibCounts.resolved += 1;
      }
    }
    completed += batch.length;
    reportLanguageProgress();
  }
  if (completed !== ids.length) {
    completed = ids.length;
    reportLanguageProgress();
  }
  if (lrclibEnabled || lrclibCounts.cachedHits || lrclibCounts.cachedMisses) {
    logEvent('info', `LRCLIB language evidence: ${lrclibCounts.cachedHits} cached hits, ${lrclibCounts.hits} provider hits, ` +
      `${lrclibCounts.cachedMisses} cached misses, ${lrclibCounts.misses} provider misses, ${lrclibCounts.errors} errors, ` +
      `${lrclibCounts.resolved} resolved`);
  }
  logEvent(
    'info',
    `Language tags checked for ${ids.length.toLocaleString('en-GB')} tracks ` +
      `(${automatic} automatic, ${aiTagged} AI, ${unknown} unavailable, ${deferred} deferred for retry)`,
  );
}
