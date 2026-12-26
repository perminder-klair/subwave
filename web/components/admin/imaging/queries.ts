'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { adminJson, type AdminFetch } from '@/lib/admin-query';
import { useAdminQuery } from '@/lib/admin-query';
import type { BedsData, SfxData, VoiceData } from './types';
import type { JingleEntry } from '../settings/shared';

export interface JinglesData { jingles?: JingleEntry[] }

export const imagingKeys = {
  all: ['imaging'] as const,
  jingles: () => ['imaging', 'jingles'] as const,
  sfx: () => ['imaging', 'sfx'] as const,
  beds: () => ['imaging', 'beds'] as const,
  voices: () => ['imaging', 'voices'] as const,
};

function useImagingResource<T>(
  key: readonly unknown[],
  path: string,
  adminFetch: AdminFetch,
  enabled: boolean,
  poll = true,
): UseQueryResult<T> {
  return useAdminQuery<T>({
    key,
    adminFetch,
    enabled,
    // Polled so the Imaging panel sees a bed or jingle finish generating; a
    // picker elsewhere passes poll=false and reads it once.
    refetchInterval: poll ? 3_000 : false,
    request: (fetcher, signal) => adminJson<T>(fetcher, path, undefined, signal),
    toastOnError: false,
  });
}

export const useJinglesQuery = (adminFetch: AdminFetch, enabled: boolean, poll = true) =>
  useImagingResource<JinglesData>(imagingKeys.jingles(), '/jingles', adminFetch, enabled, poll);
export const useSfxQuery = (adminFetch: AdminFetch, enabled: boolean, poll = true) =>
  useImagingResource<SfxData>(imagingKeys.sfx(), '/sfx', adminFetch, enabled, poll);
export const useBedsQuery = (adminFetch: AdminFetch, enabled: boolean, poll = true) =>
  useImagingResource<BedsData>(imagingKeys.beds(), '/beds', adminFetch, enabled, poll);
export const useVoicesQuery = (adminFetch: AdminFetch, enabled: boolean) =>
  useImagingResource<VoiceData>(imagingKeys.voices(), '/voices', adminFetch, enabled);
