import DialFooterView from './DialFooterView';
import { IS_OFFICIAL_HOST } from '@/lib/site';

// The site footer for server-rendered pages. Its own-site links (the press
// kit, the shop, the advertisement) are decided here because SITE_URL is only
// readable on the server: read in the browser it is always unset, so the links
// the server had printed were missing there and the page failed to hydrate.
export default function DialFooter() {
  return <DialFooterView official={IS_OFFICIAL_HOST} />;
}
