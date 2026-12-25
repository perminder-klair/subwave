import { notFound } from 'next/navigation';
import CloudPage from '@/components/cloud/CloudPage';
import { getCloudCatalog, hostedSignupsOpen } from '@/lib/cloud';
import { pageMeta } from '@/lib/seo';
import { IS_OFFICIAL_HOST } from '@/lib/site';

// The Cloud Edition: the project's paid offering (DJ Brain for self-hosted
// stations, and hosted stations), described here and sold on the portal
// (lib/cloud.ts). It exists only on the project's own site: every install
// serves this app, and another operator's domain has no business selling it
// (the same rule as the site footer, components/landing/DialFooter.tsx), so
// elsewhere it 404s.
export const metadata = pageMeta({
  title: 'SUB/WAVE — Cloud',
  description:
    'Run SUB/WAVE without the homework. DJ Brain gives your self-hosted station a hosted model and voice on one key; Hosted runs the whole station for you. 7 days free.',
  path: '/cloud',
});

// Per-request, so IS_OFFICIAL_HOST and the canonical read the runtime SITE_URL.
// The plan fetches keep their own revalidate window (lib/cloud.ts).
export const dynamic = 'force-dynamic';

export default async function Page() {
  if (!IS_OFFICIAL_HOST) notFound();
  const [catalog, signupsOpen] = await Promise.all([getCloudCatalog(), hostedSignupsOpen()]);
  return <CloudPage catalog={catalog} signupsOpen={signupsOpen} />;
}
