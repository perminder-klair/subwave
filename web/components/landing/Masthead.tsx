import MastheadView from './MastheadView';
import { IS_OFFICIAL_HOST } from '@/lib/site';

// The site header for server-rendered pages. The Cloud link sells the project's
// paid offering, so it shows only on the project's own site (IS_OFFICIAL_HOST);
// app/cloud 404s everywhere else. `dock` is for the landing page (MastheadView).
export default function Masthead({ dock = false }: { dock?: boolean }) {
  return <MastheadView cloud={IS_OFFICIAL_HOST} dock={dock} />;
}
