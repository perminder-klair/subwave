'use client';

import { ErrorState } from '@/components/ui/error-state';
import { useCardHashJump } from '../../hooks/useCardHashJump';
import { DashProvider, useDash } from './dash/DashContext';
import { DashHeader } from './dash/DashHeader';
import { DASH_WIDGETS, type DashWidgetId } from './dash/widgets/registry';

// Steer and Takeover sit right above Broadcast and Listeners, so the two rows
// take one split and their gutters meet.
const PAIRED_ROW = 'stack-mobile grid grid-cols-[1.45fr_1fr] gap-4';

// The page, top to bottom. A row of two stretches both to one height.
const ROWS: { ids: DashWidgetId[]; className?: string }[] = [
  { ids: ['mixing-desk'] },
  // The microphone, and the booth's own account beside it, so a line sent to
  // air is read back in the log, which takes the desk's height and scrolls
  // inside it.
  { ids: ['talk-desk', 'booth-log'], className: 'stack-mobile grid grid-cols-[1.2fr_1fr] gap-4' },
  // The operator's hand on the music and the talk: fire a segment, steer it, or
  // pin a show.
  { ids: ['segments'] },
  { ids: ['steer', 'takeover'], className: PAIRED_ROW },
  // Who runs the station, and who is in the room: neither fills the page alone.
  { ids: ['broadcast', 'listeners'], className: PAIRED_ROW },
  { ids: ['requests'] },
  { ids: ['apps'] },
];

export default function DashPanel() {
  // Stats' health lamps link to cards here by hash (#llm-recent-calls).
  useCardHashJump();
  return (
    <DashProvider>
      <DashPage />
    </DashProvider>
  );
}

function DashPage() {
  const { status, statusError } = useDash();
  return (
    <div className="grid gap-4">
      <DashHeader />

      {statusError && <ErrorState error={statusError} />}

      {ROWS.map(({ ids, className }) => {
        // No wrapper of its own around a widget: a dismissed Apps card draws
        // nothing, and an empty box would still take the grid's gap.
        const widgets = ids.map(id => {
          const Widget = DASH_WIDGETS[id];
          return <Widget key={id} />;
        });
        return className
          ? <div key={ids.join()} className={className}>{widgets}</div>
          : widgets;
      })}

      {!status && !statusError && <div className="text-muted italic">connecting…</div>}
    </div>
  );
}
