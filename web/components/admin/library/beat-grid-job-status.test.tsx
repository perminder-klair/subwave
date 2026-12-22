// The beat-grid preparation job's status card (library/BeatGridControls.tsx
// BeatGridJobStatus), rendered from a status already in the cache. The Library
// page shows it while a job runs and after one fails; the Stems page always.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type FunctionComponent, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BeatGridJobStatus, BeatGridLibraryJob } from './BeatGridControls';
import { LibraryProvider } from './LibraryContext';
import { beatGridsQueryKey } from '../settings/queries';
import type { AdminFetch } from '../../../lib/admin-query';

// LibraryProvider takes its children as an argument here, not a prop.
const Provider = LibraryProvider as FunctionComponent<{ adminFetch: AdminFetch; ready: boolean; children?: ReactNode }>;

type JobStatus = 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
const status = (jobStatus: JobStatus) => ({
  enabled: true, paused: false, retaggedCount: 0, prepareCues: false, prepareBlend: false, pickTimeDevice: 'cpu',
  counts: { total: 10, whole: 4, legacy: 0 },
  job: {
    kind: 'beat-grid', status: jobStatus, total: 10, ready: 4, sparse: 0, skipped: 0, failed: 1,
    prepareCues: false, prepareBlend: false, cuesPrepared: 0, noCues: 0, cueSkipped: 0, cueFailed: 0, cueError: null,
    waiting: false, paused: false, device: 'cpu', fallbackReason: null,
    error: jobStatus === 'failed' ? 'The analyzer stopped answering' : null,
  },
});
function render(jobStatus: JobStatus, libraryPage: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } });
  client.setQueryData(beatGridsQueryKey, status(jobStatus));
  const adminFetch = async () => { throw new Error('a cached status makes no request'); };
  // The Library page renders BeatGridLibraryJob; the Stems page BeatGridJobStatus.
  const card = libraryPage
    ? createElement(Provider, { adminFetch, ready: false }, createElement(BeatGridLibraryJob))
    : createElement(BeatGridJobStatus, { adminFetch, ready: false });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, card));
  client.clear();
  return html;
}

test('the Library page shows a running job and a failed one with its error', () => {
  assert.match(render('running', true), /Preparing beat grids/);
  assert.match(render('cancelling', true), /Cancelling after this track/);
  const failed = render('failed', true);
  assert.match(failed, /Beat grid run failed/);
  assert.match(failed, /The analyzer stopped answering/);
});

test('the Library page hides a finished or cancelled job; the Stems page keeps them', () => {
  assert.equal(render('complete', true), '');
  assert.equal(render('cancelled', true), '');
  assert.match(render('complete', false), /Beat grid run complete/);
  assert.match(render('cancelled', false), /Beat grid run cancelled/);
});
