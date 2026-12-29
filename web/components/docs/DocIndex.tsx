'use client';

import { usePathname } from 'next/navigation';
import { useMediaQuery } from 'usehooks-ts';
import BarIndex, { type BarIndexItem } from '@/components/landing/BarIndex';

// The width at which the docs lose their sidebar (globals.css, MANUAL).
const NO_SIDEBAR = '(max-width: 860px)';

// The manual's and the setup guide's pages, in the header's bar while the reader
// is down a page on a screen with no sidebar.
export default function DocIndex({
  pages,
  folded,
}: {
  pages: readonly BarIndexItem[];
  folded: boolean;
}) {
  const pathname = usePathname();
  const narrow = useMediaQuery(NO_SIDEBAR, { initializeWithValue: false });
  const current = pages.findIndex((p) => p.href === pathname);
  return (
    <BarIndex
      items={pages}
      current={current}
      visible={narrow && folded && current >= 0}
      hint="Pages. Now reading:"
      currentAs="page"
    />
  );
}
