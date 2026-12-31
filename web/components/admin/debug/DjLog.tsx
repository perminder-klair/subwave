'use client';

import { memo } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { fmtClock } from '../../../lib/format';
import type { StationLocale } from '../../../lib/types';
import { Card } from '../ui';
import { ScrollArea } from '../../ui/scroll-area';
import { kindTone } from './format';
import type { DebugQueue } from './types';

/** The booth log. Memoised: its rows measure their own layout on every render. */
export const DjLog = memo(function DjLog({ queue, timezone, locale }: {
  queue: DebugQueue | undefined;
  timezone?: string;
  locale?: StationLocale;
}) {
  return (
    <Card title="DJ log" sub={`${queue?.djLogCount} total · last 30${timezone ? ` · times in ${timezone}` : ''}`}>
      <ScrollArea className="max-h-72">
        <div className="grid gap-1">
          <AnimatePresence initial={false} mode="popLayout">
            {(queue?.djLog || []).map(e => (
              <m.div
                key={e.id}
                layout
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14, ease: [0.2, 0.7, 0.2, 1] }}
                className={`log ${kindTone(e.kind)}`}
              >
                <span className="t">
                  {fmtClock(e.t, timezone, locale) || '—'}
                </span>
                <span className="k">[{e.kind}]</span>
                <span className="msg">{e.message}</span>
              </m.div>
            ))}
          </AnimatePresence>
        </div>
      </ScrollArea>
    </Card>
  );
});
