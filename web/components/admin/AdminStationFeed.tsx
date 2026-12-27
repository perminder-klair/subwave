'use client';

// The console's one read of the station. `useStationFeed` is a poller, three
// requests every 5 s for each place that calls it, and the Dash alone needs the
// feed in six. So AdminShell runs it once, and everything inside the console
// reads that copy here.

import { createContext, useContext, type ReactNode } from 'react';
import { useStationFeed, type StationFeed } from '../../hooks/useStationFeed';

const FeedContext = createContext<StationFeed | null>(null);

export function AdminStationFeedProvider({ children }: { children: ReactNode }) {
  return <FeedContext.Provider value={useStationFeed()}>{children}</FeedContext.Provider>;
}

export function useAdminStationFeed(): StationFeed {
  const feed = useContext(FeedContext);
  if (!feed) throw new Error('useAdminStationFeed needs AdminStationFeedProvider (AdminShell)');
  return feed;
}
