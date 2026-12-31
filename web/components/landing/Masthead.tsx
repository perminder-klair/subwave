import type { BarIndexItem } from './BarIndex';
import MastheadView from './MastheadView';
import { IS_OFFICIAL_HOST } from '@/lib/site';

// The site header for server-rendered pages. The Cloud link sells the project's
// paid offering, so it shows only on the project's own site (IS_OFFICIAL_HOST);
// app/cloud 404s everywhere else. `dock` is for the landing page and `pages`
// for the manual and the setup guide (MastheadView).
export default function Masthead({
  dock = false,
  pages,
}: {
  dock?: boolean;
  pages?: readonly BarIndexItem[];
}) {
  return <MastheadView cloud={IS_OFFICIAL_HOST} dock={dock} pages={pages} />;
}
