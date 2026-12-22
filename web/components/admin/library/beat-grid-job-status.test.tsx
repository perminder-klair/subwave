// The preparation job on the Library page (library/BeatGridControls.tsx
// BeatGridLibraryJob), rendered from a status already in the cache. It is the
// Stems page's own job card (stems/StemsJob.tsx), shown while a job runs and
// after one fails, so the failure and its error stay in sight.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type FunctionComponent, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BeatGridLibraryJob } from './BeatGridControls';
import { LibraryProvider } from './LibraryContext';
import { beatGridsQueryKey } from '../settings/queries';
import type { AdminFetch } from '../../../lib/admin-query';
import { StemsJob, type Job } from '../stems/StemsJob';

// LibraryProvider takes its children as an argument here, not a prop.
const Provider = LibraryProvider as FunctionComponent<{ adminFetch: AdminFetch; ready: boolean; children?: ReactNode }>;
const adminFetch = async (): Promise<Response> => { throw new Error('a cached status makes no request'); };

const job = (status: Job['status'], extra: Partial<Job> = {}): Job => ({
  startedAt: 1234, kind: 'beat-grid', status, total: 10, ready: 4, sparse: 0, skipped: 0, failed: 1,
  prepareCues: false, cuesPrepared: 0, noCues: 0, cueSkipped: 0, cueFailed: 0, cueError: null,
  waiting: false, paused: false, device: 'cpu', fallbackReason: null,
  error: status === 'failed' ? 'The analyzer stopped answering' : null, ...extra,
});
function libraryPage(status: Job['status']) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } });
  client.setQueryData(beatGridsQueryKey, {
    enabled: true, paused: false, retaggedCount: 0, prepareCues: false, prepareBlend: false, pickTimeDevice: 'cpu',
    counts: { total: 10, whole: 4, legacy: 0 }, job: { ...job(status), prepareBlend: false },
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(Provider, { adminFetch, ready: false }, createElement(BeatGridLibraryJob))));
  client.clear();
  return html;
}

test('the Library page shows a running job and a failed one with its error, on the Stems job card', () => {
  assert.match(libraryPage('running'), /Mapping the beat of each song/);
  assert.match(libraryPage('cancelling'), /Stopping after this song/);
  const failed = libraryPage('failed');
  assert.match(failed, /Beat grid run failed/);
  assert.match(failed, /role="alert"[^>]*>The analyzer stopped answering</);
});

test('the Library page hides a finished or cancelled job', () => {
  assert.equal(libraryPage('complete'), '');
  assert.equal(libraryPage('cancelled'), '');
});

test('a finished run that found nothing to do says so', () => {
  const card = (j: Job) => renderToStaticMarkup(createElement(StemsJob, { job: j, adminFetch, onChanged: async () => {} }));
  assert.match(card(job('complete', { total: 0, ready: 0, failed: 0 })), /No eligible songs were found for this run/);
  assert.doesNotMatch(card(job('complete')), /No eligible songs/);
});

test('the bar-line run has its own words and counts on the card', () => {
  const card = renderToStaticMarkup(createElement(StemsJob, { adminFetch, onChanged: async () => {},
    job: job('running', { kind: 'half-bar-drops', clearDrops: 2, kicksMeasured: 3, structuresMeasured: 4 }) }));
  assert.match(card, /Placing bar lines/);
  assert.match(card, /4 measured · 2 with a clear drop · 3 with kicks · 4 with structure · 1 failed/);
});
