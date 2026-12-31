import { notFound, redirect } from 'next/navigation';
import Changelog from '@/components/changelog/Changelog';
import { getRolls, monthName } from '@/lib/changelog';
import { pageMeta } from '@/lib/seo';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ month: string }> };

export async function generateMetadata({ params }: Props) {
  const { month } = await params;
  const rolls = getRolls();
  const roll = rolls.find((r) => r.month === month);
  if (!roll) return { title: { absolute: 'SUB/WAVE — Changelog' } };
  return pageMeta({
    title: `SUB/WAVE — Changelog, ${monthName(roll.month)}`,
    description: `The ${roll.count} changes SUB/WAVE released in ${monthName(roll.month)}, version by version.`,
    // The newest month is what /changelog itself shows.
    path: roll === rolls[0] ? '/changelog' : `/changelog/${roll.month}`,
  });
}

// One month's roll. A version works too (/changelog/v1.38.0), so a link can
// name a release without knowing its month.
export default async function ChangelogMonthPage({ params }: Props) {
  const { month } = await params;
  const rolls = getRolls();
  const roll = rolls.find((r) => r.month === month);
  if (roll) return <Changelog rolls={rolls} roll={roll} />;
  const version = month.replace(/^v/, '');
  const home = rolls.find((r) => r.releases.some((x) => x.version === version));
  if (home) redirect(`/changelog/${home.month}#v${version}`);
  notFound();
}
