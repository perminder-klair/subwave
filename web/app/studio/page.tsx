import StudioPage from '@/components/studio/StudioPage';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — The Studio',
  description:
    'The Studio in the SUB/WAVE desktop app: pair a computer with your station, switch to Manual and take over live, share the desk with other DJs, and put the station on the internet.',
  path: '/studio',
});

// Per-request, so the canonical and the hosted option read the runtime SITE_URL.
export const dynamic = 'force-dynamic';

export default function Page() {
  return <StudioPage />;
}
