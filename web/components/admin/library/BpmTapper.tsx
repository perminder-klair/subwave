'use client';

import { useState } from 'react';
import { Btn } from '../ui';

export function nextTaps(previous: number[], now: number) {
  const gap = now - (previous.at(-1) ?? -Infinity);
  if (gap < 150) return previous;
  return gap > 2500 ? [now] : [...previous.slice(-15), now];
}

export function tappedBpm(taps: number[]) {
  if (taps.length < 4) return null;
  const intervals = taps.slice(1).map((t, i) => t - taps[i]!).sort((a, b) => a - b);
  // Ignore the longest and shortest intervals to soften an occasional missed beat.
  const middle = intervals.slice(1, -1);
  const bpm = Math.round(600000 * middle.length / middle.reduce((a, b) => a + b, 0)) / 10;
  return bpm >= 30 && bpm <= 300 ? bpm : null;
}

export function BpmTapper({ disabled, onSave }: { disabled?: boolean; onSave?: (bpm: number) => void }) {
  const [taps, setTaps] = useState<number[]>([]);
  const [value, setValue] = useState('');
  const bpm = Number(value);
  const valid = bpm >= 30 && bpm <= 300;
  function tap() {
    const next = nextTaps(taps, performance.now());
    if (next === taps) return;
    setTaps(next);
    setValue(tappedBpm(next)?.toString() ?? '');
  }
  return <div className="grid w-full gap-2 rounded-lg border border-[var(--separator-strong)] p-3">
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        Track BPM
        <input type="number" min="30" max="300" step="any" inputMode="decimal" disabled={disabled}
          className="w-24 rounded border border-[var(--separator-strong)] bg-bg px-2 py-2 text-ink"
          value={value} placeholder="30–300" onChange={e => { setTaps([]); setValue(e.target.value); }} />
      </label>
      <button type="button" disabled={disabled} onClick={tap}
        className="min-h-11 touch-manipulation rounded-lg border border-current px-5 font-medium active:opacity-60">
        Tap beat
      </button>
      <Btn sm disabled={disabled} onClick={() => { setTaps([]); setValue(''); }}>Reset</Btn>
      {onSave && <Btn sm disabled={disabled || !valid} onClick={() => { if (valid) onSave(bpm); }}>
        Save Track BPM
      </Btn>}
    </div>
    <div className="text-xs text-muted" role="status">
      {value && !valid ? 'Enter 30–300 BPM.' : taps.length && taps.length < 4
        ? `${4 - taps.length} more to measure` : taps.length
          ? valid ? `${value} BPM from the last ${taps.length} taps` : 'Outside 30–300 BPM. Try again.'
          : 'Enter a tempo or tap at least four beats. With Tap beat focused, you can use Space.'}
      {' '}{onSave ? 'Head and Tail stay unchanged. Undo in Reviewed.' : 'For comparison only. No changes will be saved.'}
    </div>
  </div>;
}
