'use client';

import { PreviewBar, PreviewButton, type usePreviewControls } from './PreviewControls';
import { BpmTapper } from './BpmTapper';
import { VisualMetronome } from './VisualMetronome';
import { Btn } from '../ui';
import type { Track } from './types';

export type HybridResult = Track & { basic: number; proposed: number; disposition: 'increase' | 'largeIncrease' | 'aboveCeiling' | 'nearDouble' | 'decrease' };
export type HybridCounts = { applied?: number; largeIncrease?: number; aboveCeiling?: number; outdated?: number } & Record<Exclude<HybridResult['disposition'], 'largeIncrease' | 'aboveCeiling'> | 'agreement' | 'weak' | 'unsupported' | 'deferred' | 'cached', number>;
export function HybridSummary({ counts }: { counts: HybridCounts }) {
  return <span className="block text-xs text-muted">
    {counts.applied ? <>Hybrid · {counts.applied} increases applied · {counts.increase} suggested</>
      : <>Hybrid preview only · Increases {counts.increase}</>} · Near double time {counts.nearDouble} · Decreases {counts.decrease}
    {!!counts.largeIncrease && <> · More than double {counts.largeIncrease}</>}
    {!!counts.aboveCeiling && <> · Above 180 BPM {counts.aboveCeiling}</>}
    <span className="block">Agreements {counts.agreement} · Weak grids {counts.weak} · Insufficient support {counts.unsupported}
      {counts.deferred > 0 && <> · {counts.deferred} deferred</>}
      {!!counts.outdated && <> · {counts.outdated} not checked: update the analyzer, then scan again</>}
      {counts.cached > 0 && <> · {counts.cached} already checked</>}
    </span>
  </span>;
}

// The same row in both lists: a suggestion can be accepted, a saved one undone.
export function HybridBpmRow({ row, controls, saved = false, disabled, onDecide }: {
  row: HybridResult; controls: ReturnType<typeof usePreviewControls>;
  saved?: boolean; disabled?: boolean; onDecide: (action: 'accept' | 'undo') => void;
}) {
  const { snap, player, linkFor } = controls;
  return (
    <li key={row.id} className="px-3 py-2">
      <div className="flex items-center gap-3">
        <PreviewButton track={row} snap={snap} onPress={() => player?.toggle(row.id, linkFor(row.id))} />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink">{row.title} <span className="text-muted">· {row.artist}</span></div>
          <div className="text-xs text-muted">{row.basic} → {row.proposed} BPM · {saved ? 'Saved' :
            { increase: 'Increase candidate', largeIncrease: 'More than double, check by ear', aboveCeiling: 'Review above 180 BPM', nearDouble: 'Check double time', decrease: 'Check lower tempo' }[row.disposition]
          }</div>
        </div>
        {saved ? <Btn sm disabled={disabled} aria-label={`Undo BPM for ${row.title}`} onClick={() => onDecide('undo')}>Undo</Btn>
          : <Btn sm disabled={disabled} aria-label={`Accept ${row.proposed} BPM for ${row.title}`} onClick={() => onDecide('accept')}>Accept</Btn>}
      </div>
      {snap.id === row.id && player && <>
        <PreviewBar track={row} snap={snap} player={player} />
        <BpmTapper />
        <VisualMetronome snap={snap} stored={row.basic} proposed={row.proposed} label="Track BPM" />
      </>}
    </li>
  );
}
