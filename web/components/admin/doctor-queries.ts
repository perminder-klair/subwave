'use client';

import type { QueryClient } from '@tanstack/react-query';
import { adminJson, adminResponse, type AdminFetch } from '@/lib/admin-query';
import { useAdminMutation, useAdminQuery } from '@/lib/admin-query';

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skip';
export type DoctorFixId = 'refresh-playlist' | 'restart-mixer' | 'generate-jingles' | 'tag-library' | 'subsonic-reset';

export interface DoctorFixAction {
  id: DoctorFixId;
  label: string;
}

export interface DoctorFinding {
  label: string;
  status: DoctorStatus;
  detail?: string;
  hint?: string;
  fix?: DoctorFixAction;
  dismissed?: boolean;
}

export interface DoctorSection {
  name: string;
  findings: DoctorFinding[];
}

export interface DoctorReport {
  t: string;
  sections: DoctorSection[];
  counts: { ok: number; warn: number; fail: number; skip: number };
}

export interface DoctorReviewPriority {
  title: string;
  severity: 'low' | 'med' | 'high';
  why: string;
  suggestedFix: string;
  fixId?: DoctorFixId | null;
}

export interface DoctorReview {
  available: boolean;
  reason?: string;
  overall?: 'healthy' | 'attention' | 'critical';
  summary?: string;
  priorities?: DoctorReviewPriority[];
}

export interface DoctorLast {
  report: DoctorReport | null;
  review: DoctorReview | null;
}

/** `GET /doctor/summary`: the last run's headline, for the top-bar badge. */
export interface DoctorSummary {
  t: string | null;
  counts: DoctorReport['counts'] | null;
  overall: DoctorReview['overall'] | null;
}

export const doctorKeys = {
  all: ['doctor'] as const,
  last: () => ['doctor', 'last'] as const,
  summary: () => ['doctor', 'summary'] as const,
};

// The summary is a projection of the last run, so it refetches whenever the
// panel lands a new report or review; the controller has stored both by then.
export function finishReport(
  client: QueryClient,
  report: DoctorReport,
  review: DoctorReview | null,
): void {
  client.setQueryData<DoctorLast>(doctorKeys.last(), { report, review });
  void client.invalidateQueries({ queryKey: doctorKeys.summary(), exact: true });
}

export function useDoctorLastQuery(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<DoctorLast>({
    key: doctorKeys.last(),
    adminFetch,
    enabled,
    request: async (fetcher, signal) => {
      const response = await adminJson<Partial<DoctorLast>>(
        fetcher, '/doctor/last', undefined, signal,
      );
      return { report: response.report ?? null, review: response.review ?? null };
    },
    toastOnError: false,
  });
}

// Polled, so a check run from another tab or an MCP client still reaches the
// badge.
export function useDoctorSummaryQuery(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<DoctorSummary>({
    key: doctorKeys.summary(),
    adminFetch,
    enabled,
    refetchInterval: () => 60_000,
    request: (fetcher, signal) => adminJson<DoctorSummary>(fetcher, '/doctor/summary', undefined, signal),
    toastOnError: false,
  });
}

export function useDoctorReviewMutation(adminFetch: AdminFetch) {
  return useAdminMutation<DoctorReview, DoctorReport>({
    adminFetch,
    request: (report, fetcher) => adminJson<DoctorReview>(fetcher, '/doctor/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ report }),
    }),
    onDone: (review, report, client) => finishReport(client, report, review),
    toastOnError: false,
  });
}

export function useDoctorFixMutation(adminFetch: AdminFetch) {
  return useAdminMutation<void, { id: DoctorFixId; path: string }>({
    adminFetch,
    request: async ({ path }, fetcher) => {
      await adminResponse(fetcher, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    },
    onDone: async (_data, _vars, client) => {
      await client.invalidateQueries({ queryKey: doctorKeys.last(), exact: true, refetchType: 'none' });
    },
    toastOnError: false,
  });
}

export interface DoctorDismissal {
  section: string;
  label: string;
  /** The finding's detail exactly as reported: a dismissal names one warning. */
  detail?: string;
}

// Dismiss and restore both answer with the re-projected last run; adopt it as
// the cached `last` and refetch the header badge's summary.
function adoptDismissalResult(next: DoctorLast, client: QueryClient): void {
  client.setQueryData<DoctorLast>(doctorKeys.last(), {
    report: next.report ?? null,
    review: next.review ?? null,
  });
  void client.invalidateQueries({ queryKey: doctorKeys.summary(), exact: true });
}

export function useDoctorDismissMutation(adminFetch: AdminFetch) {
  return useAdminMutation<DoctorLast, DoctorDismissal>({
    adminFetch,
    request: (payload, fetcher) => adminJson<DoctorLast>(fetcher, '/doctor/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
    onDone: (next, _vars, client) => adoptDismissalResult(next, client),
    toastOnError: false,
  });
}

/** Restores one dismissal, or every one when called with an empty object. */
export function useDoctorRestoreMutation(adminFetch: AdminFetch) {
  return useAdminMutation<DoctorLast, DoctorDismissal | Record<string, never>>({
    adminFetch,
    request: (payload, fetcher) => adminJson<DoctorLast>(fetcher, '/doctor/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
    onDone: (next, _vars, client) => adoptDismissalResult(next, client),
    toastOnError: false,
  });
}
