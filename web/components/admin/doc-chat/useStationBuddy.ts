'use client';

import { useStationFeed } from '../../../hooks/useStationFeed';
import { useTalking } from '../../../hooks/useTalking';
import { useAdminAuth } from '../../../lib/adminAuth';
import { stationBuddy, type StationBuddy } from '../doctor-mood';
import { useDoctorSummaryQuery } from '../doctor-queries';
import { useDocChatState } from './DocChatProvider';

/** How DJ Doc feels about the station when he has nothing to do: the badge's
 *  own rule, for the chat's figure. */
export function useStationBuddy(): StationBuddy {
  const { adminFetch } = useAdminAuth();
  const { signals } = useDocChatState();
  const { session, streamOnline } = useStationFeed();
  const talking = useTalking(session.messages, 0);
  const summary = useDoctorSummaryQuery(adminFetch, true);
  return stationBuddy({ ...signals, streamOnline, talking, summary: summary.data ?? null });
}
