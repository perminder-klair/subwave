// Which way an admin page arrives. The rail is the map: a page further down it
// comes up from below, one further up comes down from above. Pure, so the rail
// links and the tests ask the same question.

export type PageTurn = 'admin-next' | 'admin-prev';

/** For a link in the phone's nav drawer: the drawer sliding away is the move. */
export const STILL_TURN = ['admin-still'];

const pathOf = (href: string): string => href.replace(/[?#].*$/, '');

/** Where a path sits in the rail: its longest matching item, or -1. */
function railIndex(path: string, rail: readonly string[]): number {
  let best = -1;
  let length = 0;
  rail.forEach((href, i) => {
    const item = pathOf(href);
    if (item.length > length && (path === item || path.startsWith(`${item}/`))) {
      best = i;
      length = item.length;
    }
  });
  return best;
}

/** The transition types for a rail link. Undefined for the page already open
 *  (a `?tab=` link) and for a page the rail doesn't list, which cross-fades. */
export function pageTurn(
  from: string | null,
  to: string,
  rail: readonly string[],
): PageTurn[] | undefined {
  if (!from) return undefined;
  const a = railIndex(from, rail);
  const b = railIndex(pathOf(to), rail);
  if (a < 0 || b < 0 || a === b) return undefined;
  return [b > a ? 'admin-next' : 'admin-prev'];
}
