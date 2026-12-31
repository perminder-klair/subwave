import Changelog from '@/components/changelog/Changelog';
import { getRolls } from '@/lib/changelog';
import { pageMeta } from '@/lib/seo';

// Per-request, like /news: the canonical comes from the runtime SITE_URL, and
// the changelog is read from disk (lib/changelog.ts).
export const dynamic = 'force-dynamic';

export function generateMetadata() {
  return pageMeta({
    title: 'SUB/WAVE — Changelog',
    description:
      'Every change in every SUB/WAVE release, printed as a player-piano roll you can read or play.',
    path: '/changelog',
  });
}

export default function ChangelogPage() {
  const rolls = getRolls();
  return <Changelog rolls={rolls} roll={rolls[0]} />;
}
