// Suspense fallbacks for the catalog-backed broadsheet pages. Those routes are
// force-dynamic and await a remote catalog, so data-dependent regions sit behind
// boundaries and the static shell flushes first. These placeholders reserve the
// real layout's footprint so the stream-in doesn't shift anything.
//
// Server components: no state, no effects, nothing to hydrate.

/** `count` should be roughly a screenful: enough to hold the scroll height
 *  steady, not so many that a short catalog visibly collapses on arrival. */
export function CatalogGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <ul className="bs-stations-grid" role="status" aria-label="Loading catalog">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="bs-skeleton-card" aria-hidden="true">
          <span className="bs-skeleton bs-skeleton-line-title" />
          <span className="bs-skeleton bs-skeleton-line" />
          <span className="bs-skeleton bs-skeleton-line bs-skeleton-line-wide" />
          <span className="bs-skeleton bs-skeleton-line bs-skeleton-line-short" />
        </li>
      ))}
    </ul>
  );
}
