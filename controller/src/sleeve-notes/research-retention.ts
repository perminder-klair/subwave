import type Database from 'better-sqlite3';

const DETAIL_RETENTION_DAYS = 30;
const BATCH_LIMIT = 500;

export function compactResearchHistory(db: Database.Database, now = new Date()): void {
  const cutoff = new Date(now.getTime() - DETAIL_RETENTION_DAYS * 86_400_000).toISOString();
  // These temp IDs are shared by the rollup and delete inside the transaction.
  db.exec('CREATE TEMP TABLE IF NOT EXISTS research_retention_batch(id TEXT PRIMARY KEY) WITHOUT ROWID');
  const compact = db.transaction(() => {
    db.prepare(`INSERT INTO research_retention_batch SELECT id FROM sleeve_provider_requests
      WHERE requested_at < ? ORDER BY requested_at LIMIT ?`).run(cutoff, BATCH_LIMIT);
    db.exec(`INSERT INTO sleeve_provider_request_daily
      SELECT substr(requested_at,1,10),provider,capability,outcome,COALESCE(status_code,0),COUNT(*),MAX(requested_at)
      FROM sleeve_provider_requests WHERE id IN (SELECT id FROM research_retention_batch)
      GROUP BY 1,2,3,4,5
      ON CONFLICT(day,provider,capability,outcome,status) DO UPDATE SET
        requests=requests+excluded.requests,last_requested_at=MAX(last_requested_at,excluded.last_requested_at);
      DELETE FROM sleeve_provider_requests WHERE id IN (SELECT id FROM research_retention_batch);
      DELETE FROM research_retention_batch;`);

    db.prepare(`INSERT INTO research_retention_batch SELECT job.id FROM sleeve_research_jobs job
      WHERE provider='genius' AND subject_type='recording' AND state='complete' AND operator_requested=0
        AND capability IN ('library-seed','sample-traversal','expand-samples') AND completed_at<?
        AND NOT EXISTS (SELECT 1 FROM sleeve_queue_promotions WHERE job_id=job.id)
        AND NOT EXISTS (SELECT 1 FROM sleeve_research_progress WHERE job_id=job.id)
        AND NOT EXISTS (SELECT 1 FROM sleeve_wikipedia_rescan_requests WHERE job_id=job.id)
        AND NOT EXISTS (SELECT 1 FROM sleeve_wikipedia_scan_progress WHERE job_id=job.id)
        AND NOT EXISTS (SELECT 1 FROM sleeve_wikipedia_scan_chunks WHERE job_id=job.id)
        AND NOT EXISTS (SELECT 1 FROM sleeve_wikipedia_scan_history WHERE job_id=job.id)
      ORDER BY completed_at LIMIT ?`).run(cutoff, BATCH_LIMIT);
    db.exec(`INSERT INTO sleeve_genius_completed_jobs
      SELECT subject_id,capability,attempts,completed_at FROM sleeve_research_jobs
      WHERE id IN (SELECT id FROM research_retention_batch)
      ON CONFLICT(subject_id,capability) DO UPDATE SET attempts=excluded.attempts,completed_at=excluded.completed_at;
      DELETE FROM sleeve_research_jobs WHERE id IN (SELECT id FROM research_retention_batch);
      DELETE FROM research_retention_batch;`);
  });
  for (let batch = 0; batch < 8; batch++) compact.immediate();
}
