import { Card } from './ui';
import { fmtGb, fmtMeasured, usageCaveat, type StemUsageResponse } from './settings/stem-budget';

export default function StemCacheUsageCard({ response, loading, unavailable }: {
  response?: StemUsageResponse;
  loading?: boolean;
  unavailable?: boolean;
}) {
  const usage = response?.usage;
  if (!usage) {
    return (
      <Card title="Stem cache usage">
        <p className="text-sm text-muted">{loading ? 'Reading cache usage…' : unavailable ? 'Cache usage could not be read.' : 'Usage appears after the cache is measured.'}</p>
      </Card>
    );
  }

  const newStyleBytes = Math.min(usage.bytes, usage.pickWindowBytes ?? 0);
  const newStyleDirs = Math.min(usage.dirs, usage.pickWindowDirs ?? 0);
  const budget = response?.budgetBytes;
  const scale = Math.max(1, usage.bytes, budget ?? 0);
  const measured = fmtMeasured(usage.measuredAt);
  const categories = [
    { title: 'Old stems', bytes: usage.bytes - newStyleBytes, count: usage.dirs - newStyleDirs, unit: 'track caches', color: 'text-ink', start: 0 },
    { title: 'Stem mixes', bytes: newStyleBytes, count: newStyleDirs, unit: 'stem windows', color: 'text-vermilion', start: usage.bytes - newStyleBytes },
  ];

  return (
    <Card title="Stem cache usage">
      <div className="grid gap-3 text-sm">
        <p className="tabular-nums">
          <strong>{fmtGb(usage.bytes)} used</strong>
          {budget != null && <span className="text-muted"> · {fmtGb(budget)} budget</span>}
          {budget != null && usage.bytes > budget && (
            <span className="text-destructive"> · {fmtGb(usage.bytes - budget)} over budget</span>
          )}
        </p>
        <svg aria-hidden="true" className="h-3 w-full rounded bg-ink/10">
          {categories.map(category => (
            <rect key={category.title} className={category.color} fill="currentColor"
              x={`${100 * category.start / scale}%`} width={`${100 * category.bytes / scale}%`} height="100%" />
          ))}
          {budget != null && usage.bytes > budget && (
            <rect className="fill-bg" x={`${100 * budget / scale}%`} width="2" height="100%" />
          )}
        </svg>
        <dl className="grid gap-x-5 gap-y-2 sm:grid-cols-2">
          {categories.map(category => (
            <div key={category.title} className="flex flex-wrap items-baseline gap-x-2">
              <dt className="font-medium"><span aria-hidden="true" className={`mr-2 inline-block size-2 rounded-sm bg-current ${category.color}`} />{category.title}</dt>
              <dd className="text-muted tabular-nums">{fmtGb(category.bytes)} · {category.count.toLocaleString('en-GB')} {category.unit}</dd>
            </div>
          ))}
        </dl>
        {measured && <p className="text-muted">Measured {measured}{usageCaveat(usage)}</p>}
      </div>
    </Card>
  );
}
