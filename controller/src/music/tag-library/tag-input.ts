// What the tagger sends the LLM for one track, how its answer is stored, and the
// untaggable memory keyed on that input (#2283).
//
// The prompts tell the model to answer {"moods":[],"energy":"medium"} when it
// cannot tell, and a silent hidden track or a bare "Track 01" gets that answer
// every time. Nothing used to remember it, so the same tracks went to the LLM on
// every run, twice (the seed pass, then a phase-4 re-check). Now an empty answer
// leaves the row untagged with `untaggable_key` set to the hash of what was
// asked: this track's input, the prompt stamp (TAGGER_CONTRACT_VERSION plus the
// live mood vocabulary) and the model that answered. A run skips the track while
// that key still matches, so a metadata edit, a vocabulary or contract change,
// or another model asks again, and an operator's clear does too.
//
// One builder serves the call and the check. Anything added to the LLM's input
// belongs in `tagInputFor`, so it joins the key and a change to it re-asks.
// Since #2281 that includes the measured evidence (tempo, key mode, the vocal
// verdict, through taggerAcoustics) and the stored Last.fm tags. The key hashes
// that evidence as the prompt renders it (formatEvidence), not the raw
// measurements: new evidence is a new question, but a re-analysis that moves a
// BPM within its tempo band, or a vocal span by a few ms, asks the model exactly
// what it was asked before, so it is not asked again.
// One writer, `recordTagAnswer`, stores every LLM answer, from the bulk batch
// loop and the admin Retag route alike, so neither can save an empty answer, or
// one with no energy, as a tag.
//
// An answer is stored under the label of the leg that gave it, the one the LLM
// layer reports (`TagResult.answeredBy`, djObject `onAnsweredBy`): in dual-LLM
// mode each pinned leg's own, otherwise the primary's, or the backup's when the
// unpinned call failed over (#2929). The same label is the `model` stamp on a
// tagged row. The stamp's `model` is the leg the caller asked, used only for an
// answer that names no leg (none from tagOne or tagBatch). So a "can't tell"
// from a backup is never remembered as the primary's: with sharing off
// (`sharedTagLeg`) the run and the schedule's count leave the backup's label
// out, and the primary asks about the track again.
//
// `recordTagAnswer` also writes the measured stamp (tracks.tagged_measured,
// #2281) from the same input, so it says what this answer heard. An untaggable
// answer writes no tag, so it writes no stamp either.

import { createHash } from 'node:crypto';
import * as db from '../library-db.js';
import * as settings from '../../settings.js';
import { promptVocabHash } from '../embeddings.js';
import { fallbackLeg } from '../../llm/provider.js';
import { tagModelLabel } from './tag-model-label.js';
import { TAG_CALL_KIND } from '../../schemas/llm-call-models.js';
import { TAGGER_CONTRACT_VERSION, type TaggableSong, type TagResult } from '../tagger-core.js';
import { formatEvidence } from '../tagger-evidence.js';
import { hasTaggerSoundWords, taggerAcoustics } from '../sound-line.js';
import { selectReask } from './reask-policy.js';

export function tagInputFor(t: db.TrackRecord): TaggableSong {
  return {
    title: t.title ?? undefined,
    artist: t.artist ?? undefined,
    album: t.album ?? undefined,
    year: t.year ?? undefined,
    genres: t.genres,
    acoustics: taggerAcoustics(t),
    lastfmTags: t.lastfmTags,
    discogsTags: t.discogsTags,
  };
}

// The prompt stamp every LLM tag call is asked and stored with: the tagger
// contract plus the live mood vocabulary.
export function tagPromptStamp(): string {
  return promptVocabHash(TAGGER_CONTRACT_VERSION);
}

// The backup leg a run shares its tag batches with, or null: none configured, or
// `llm.fallback.shareTagging` is off (#2453). The one place that switch is read,
// so the run and the labels below can't disagree about who tags.
export function sharedTagLeg() {
  if (settings.get()?.llm?.fallback?.shareTagging === false) return null;
  return fallbackLeg(TAG_CALL_KIND);
}

// Every label a run may stamp a marker with, from settings alone: the
// primary's, and in dual-LLM mode a configured fallback's. The run itself
// narrows this to the legs it can reach (resolveTagConsumers). Without that
// probe a marker from the fallback always reads as matching, which is right
// while the fallback is reachable: the run holds that row back too. When the
// probe finds the fallback unreachable, the run drops its label and asks
// those rows again through the primary, so they are work this count misses.
export function tagModelLabels(): string[] {
  const labels = [tagModelLabel()];
  const fb = sharedTagLeg();
  if (fb && !labels.includes(fb.label)) labels.push(fb.label);
  return labels;
}

export function untaggableKey(input: TaggableSong, promptHash: string, model: string): string {
  // The evidence fields are hashed as formatEvidence renders them, not raw. A
  // new evidence field must be destructured out here and rendered through
  // formatEvidence too, or it lands in `metadata` and is hashed raw.
  const { acoustics: _acoustics, lastfmTags: _lastfmTags, discogsTags: _discogsTags, ...metadata } = input;
  const asked = { ...metadata, evidence: formatEvidence(input) };
  return createHash('sha256').update(JSON.stringify([asked, promptHash, model])).digest('hex');
}

export interface TagStamp {
  source: db.TagSource;
  promptHash: string;
  // The label of the leg the caller asked; an answer naming the leg that gave
  // it (`answeredBy`) is stored under that one instead.
  model: string;
}

// The label an answer is stored and counted under: the leg that gave it, else
// the one asked. recordTagAnswer stores under it and the run's per-leg tally
// (tag.ts) counts by it, so the row stamp and the panel name one model.
export function answeredLabel(result: TagResult, asked: string): string {
  return result.answeredBy ?? asked;
}

// Store one LLM answer for `id`, asked with `input`. An answer with no usable
// mood is untaggable: the row is left untagged and marked, never written as a
// `moods='[]'` tag. An answer with moods but no energy is a failed answer, not
// a tag (#2488): nothing is written, so a stored energy is never replaced with
// NULL and no untaggable marker is set, and the next run asks again. The caller
// counts it as an error.
export type TagAnswerOutcome = 'tagged' | 'untaggable' | 'no-energy';

export function recordTagAnswer(
  id: string, input: TaggableSong, result: TagResult, stamp: TagStamp,
): TagAnswerOutcome {
  const model = answeredLabel(result, stamp.model);
  if (result.moods.length === 0) {
    db.markTrackUntaggable(id, untaggableKey(input, stamp.promptHash, model));
    return 'untaggable';
  }
  if (result.energy == null) return 'no-energy';
  db.upsertTrackTags(id, {
    moods: result.moods,
    energy: result.energy,
    source: stamp.source,
    confidence: null,
    promptHash: stamp.promptHash,
    model,
    taggedMeasured: hasTaggerSoundWords(input.acoustics),
  });
  return 'tagged';
}

// Whether a stored untaggable mark still matches what a run would ask `t` now,
// under any of the run's models (dual-LLM mode stamps each leg's own label).
// The one staleness rule: the run's start, its re-ask after the analysis
// (reask-policy.ts) and the schedule's work count all go through it.
function untaggableMarkHolds(t: db.TrackRecord, key: string, promptHash: string, models: string[]): boolean {
  const input = tagInputFor(t);
  return models.some(m => untaggableKey(input, promptHash, m) === key);
}

// The untagged ids whose marker still matches what this run would ask.
export function rememberedUntaggable(promptHash: string, models: string[]): Set<string> {
  const out = new Set<string>();
  for (const { id, key } of db.untaggableMarks()) {
    const t = db.getTrack(id);
    if (!t) continue;
    if (untaggableMarkHolds(t, key, promptHash, models)) out.add(id);
  }
  return out;
}

// The tracks of `scope` a run asks again after its analysis (reask-policy.ts),
// read from the library as it stands now.
export function reaskAfterAnalysis(
  scope: readonly string[], couldNotTell: ReadonlySet<string>, promptHash: string, models: string[],
): string[] {
  const marks = new Map(db.untaggableMarks().map(m => [m.id, m.key]));
  return selectReask(
    scope,
    couldNotTell,
    marks,
    (id, key) => {
      const t = db.getTrack(id);
      return !t || untaggableMarkHolds(t, key, promptHash, models);
    },
  );
}
