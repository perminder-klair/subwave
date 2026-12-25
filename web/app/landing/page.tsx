import Landing from '../../components/Landing';
import { getShowcaseStations } from '@/lib/stations';
import { LANDING_DESCRIPTION, pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — A real internet radio station',
  description: LANDING_DESCRIPTION,
  path: '/landing',
});

// Per-request so canonical/og:url pick up the runtime SITE_URL. The
// showcase-station fetch keeps its own ISR revalidate window (per-fetch options
// win over the force-dynamic no-store default), so this costs a re-render from
// cached data, not a catalog refetch per request.
export const dynamic = 'force-dynamic';

// Fixed app-shell layout: pinch-zoom locked out on mobile. Merges with root.
export const viewport = {
  maximumScale: 1,
  userScalable: false,
};

export default async function LandingPreviewPage() {
  return <Landing stations={await getShowcaseStations()} />;
}
