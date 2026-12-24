// Playback uses an edge only when that individual reading was reviewed.
// Grid coordinates remain independent of these tempo labels.
import { BPM_STAMP_SQL } from './bpm-review.js';

const positive = (value: string) => `CASE WHEN typeof(${value}) IN ('integer','real') AND ${value} > 0 THEN ${value} END`;

export function trackTempoSql() {
  // Basic Librosa is the original measurement, stored as legacy-head.
  return `CASE WHEN t.track_bpm_estimate IS NULL OR t.track_bpm_estimate = 'legacy-head' THEN COALESCE(${positive('t.track_bpm')}, ${positive('t.bpm')}) END`;
}

export function reviewedEdgeSql(side: 'head' | 'tail') {
  const column = side === 'head' ? 't.head_bpm' : 't.tail_bpm';
  const index = side === 'head' ? 1 : 2;
  const preview = '(CASE WHEN json_valid(r.preview_json) THEN r.preview_json END)';
  // Reviews store the SQLite json_array snapshot as a string inside the preview.
  const state = `json_extract(${preview}, '$.state')`;
  return `CASE WHEN ${column} > 0 AND EXISTS (
    SELECT 1 FROM bpm_review r JOIN bpm_listening_evidence e
      ON e.track_id = r.track_id AND e.stamp = r.stamp AND e.token = json_extract(${preview}, '$.token')
    WHERE r.track_id = t.id AND r.stamp = ${BPM_STAMP_SQL}
      AND r.decision IN ('accept','keep') AND r.chosen_bpm = t.bpm
      AND e.reading = '${side}' AND e.choice IN ('stored','proposed','half','double')
      AND json_extract(CASE WHEN json_valid(${state}) THEN ${state} END, '$[${index}]') = ${column}
  ) THEN ${column} END`;
}

export function playbackTempoSql(side: 'head' | 'tail') {
  return `COALESCE(${reviewedEdgeSql(side)}, ${trackTempoSql()})`;
}
