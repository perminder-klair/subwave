'use client';

import { useState } from 'react';
import { ErrorState } from '@/components/ui/error-state';
import { useCardHashJump } from '../../hooks/useCardHashJump';
import { DashProvider, useDash } from './dash/DashContext';
import { DashGrid, showWidget, useRunningOffPage } from './dash/DashGrid';
import { DashHeader } from './dash/DashHeader';
import { DashLayoutProvider, useDashLayout } from './dash/DashLayout';
import { DASH_WIDGETS } from './dash/widgets/catalog';
import { Btn } from './ui';

export default function DashPanel() {
  return (
    <DashProvider>
      <DashLayoutProvider>
        <DashPage />
      </DashLayoutProvider>
    </DashProvider>
  );
}

function DashPage() {
  const { status, statusError } = useDash();
  // Stats' health lamps link to cards here by hash (#requests).
  useCardHashJump();
  return (
    <div className="grid grid-cols-1 gap-4">
      <DashHeader />

      {statusError && <ErrorState error={statusError} />}

      <LinkedWidgetMissing />
      <DashGrid />

      {!status && !statusError && <div className="text-muted italic">connecting…</div>}
    </div>
  );
}

/** A link came for a card that is not on this dashboard: say so, and offer it,
 *  where the jump would otherwise do nothing. A running steer or takeover is
 *  drawn although its card was removed, so there the jump lands. */
function LinkedWidgetMissing() {
  const { available, canEdit, editing, busy, addNow } = useDashLayout();
  const { running, asking } = useRunningOffPage();
  const [anchor, setAnchor] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash.slice(1)));
  const widget = DASH_WIDGETS.find(w => w.anchor === anchor);
  if (!widget || !canEdit || editing || !available.some(w => w.id === widget.id)) return null;
  if ([...running, ...asking].some(id => id === widget.id)) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border border-dashed border-ink/50 px-3 py-2 text-[13px]">
      <span className="mr-auto">The {widget.title} card is not on your dashboard.</span>
      <Btn sm onClick={() => setAnchor('')} disabled={busy}>Not now</Btn>
      <Btn
        sm
        disabled={busy}
        onClick={() => {
          void addNow(widget.id).then(added => {
            if (added) showWidget(widget.id);
          });
        }}
      >
        Add it
      </Btn>
    </div>
  );
}
