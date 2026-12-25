import * as db from '../library-db.js';
import { LANGUAGE_LYRIC_SAMPLE_MIN, sampleLyrics } from '../language-tagger.js';
import { parseLrc, plainLyrics } from '../lrc.js';
import { lrclib, lyricsAnswerExpired, type LrclibClient, type LrclibTrack } from '../lrclib.js';
import { isInstrumentalMarker } from '../lyric-vocal.js';

export type LrclibEvidenceResult = {
  status: 'hit' | 'miss' | 'cached-hit' | 'cached-miss' | 'disabled' | 'error';
  sample: string;
  instrumental: boolean;
};

const empty = (status: LrclibEvidenceResult['status']): LrclibEvidenceResult => ({
  status, sample: '', instrumental: false,
});

export async function lrclibEvidence(
  track: Pick<db.TrackRecord, 'id' | 'artist' | 'title' | 'album' | 'durationSec' | 'musicBrainzId'>,
  { allowLookup, client, now = Date.now() }: { allowLookup: boolean; client?: LrclibClient; now?: number },
): Promise<LrclibEvidenceResult> {
  if (!track.title?.trim() || !track.artist?.trim() || !track.durationSec || !Number.isFinite(track.durationSec) || track.durationSec < 1) {
    return empty('disabled');
  }
  const signature: LrclibTrack = {
    title: track.title, artist: track.artist, album: track.album, durationSec: track.durationSec,
  };
  const key = JSON.stringify([signature.title, signature.artist, signature.album, signature.durationSec, track.musicBrainzId]);
  const cached = db.getVerifiedLyricEvidence(track.id, key);
  if (cached && !lyricsAnswerExpired(cached.checkedAt, now)) {
    return { status: cached.sample || cached.instrumental ? 'cached-hit' : 'cached-miss', sample: cached.sample, instrumental: cached.instrumental };
  }
  if (!allowLookup) return empty('disabled');

  try {
    const answer = await (client ?? lrclib()).find(signature, { verifyRecording: true });
    const sungSample = (lines: ReadonlyArray<{ text: string }> = []) =>
      sampleLyrics(lines.filter(line => !isInstrumentalMarker(line.text)).map(line => line.text).join(' '));
    const plain = sungSample(plainLyrics(answer?.plainLyrics)?.lines);
    const synced = plain.length >= LANGUAGE_LYRIC_SAMPLE_MIN ? '' : sungSample(parseLrc(answer?.syncedLyrics)?.lines);
    const sample = plain.length >= synced.length ? plain : synced;
    const instrumental = answer?.instrumental === true && !sample;
    db.setVerifiedLyricEvidence(track.id, { recordingKey: key, checkedAt: now, sample, instrumental });
    return { status: answer ? 'hit' : 'miss', sample, instrumental };
  } catch {
    return empty('error');
  }
}
