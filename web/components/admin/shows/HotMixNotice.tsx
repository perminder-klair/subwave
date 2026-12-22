'use client';

// The line under a show's Hot Mix switch saying what the station still lacks
// for it (hot-mix-notice.ts), and where to fix it, or which beat model measured
// its grids. Nothing while the switch is off, while there is nothing to say, or
// while the controller cannot say.

import type { AdminFetch } from '@/lib/admin-query';
import { settingsHref } from '../settings/settings-link';
import { hotMixNoticeLines, type HotMixGridStatus } from './hot-mix-notice';
import { useHotMixGridStatusQuery } from './queries';

const LINKS = {
  settings: { href: settingsHref('library', 'beat-grids'), label: 'Settings → Library → Beat grids' },
  library: { href: '/admin/library', label: 'Library → Prepare beat grids' },
  stems: { href: '/admin/library/stems', label: 'Library → Stems' },
  models: { href: 'https://github.com/perminder-klair/subwave/blob/main/docs/tts-heavy.md', label: 'docs/tts-heavy.md' },
};

export function HotMixNoticeView({ status }: { status: HotMixGridStatus | undefined }) {
  const lines = hotMixNoticeLines(status);
  if (!lines.length) return null;
  return (
    <div role="status" className="grid gap-1 border border-ink bg-[var(--ink-softer)] p-3 text-sm">
      {lines.map(line => (
        <span key={line.key} className={line.key === 'model' ? 'field-hint' : 'field-hint text-vermilion'}>
          {line.text}{' '}
          <a className="underline" href={LINKS[line.link].href} {...(line.link === 'models' ? { target: '_blank', rel: 'noreferrer' } : {})}>{LINKS[line.link].label}</a>
        </span>
      ))}
    </div>
  );
}

export function HotMixNotice({ adminFetch, enabled }: { adminFetch: AdminFetch; enabled: boolean }) {
  const status = useHotMixGridStatusQuery(adminFetch, enabled);
  return enabled ? <HotMixNoticeView status={status.data} /> : null;
}
