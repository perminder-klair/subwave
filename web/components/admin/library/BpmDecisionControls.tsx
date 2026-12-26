'use client';

import { useState } from 'react';
import { BpmTapper } from './BpmTapper';
import { Btn } from '../ui';

type Choice = 'stored' | 'proposed' | 'half' | 'double';
export type BpmChoices = Record<'track' | 'head' | 'tail', Choice>;

export type BpmSelection = BpmChoices | { track: number; head: 'stored'; tail: 'stored' };

export function defaultBpmChoices(row: { head: number | null; tail: number | null }): BpmChoices {
  return { track: 'proposed', head: row.head == null ? 'stored' : 'proposed', tail: row.tail == null ? 'stored' : 'proposed' };
}

export function BpmDecisionControls({ row, disabled, choices, onChoices, onDecide }: {
  row: { token: string | null; original: number; proposed: number; oldHead: number | null;
    oldTail: number | null; head: number | null; tail: number | null };
  disabled: boolean;
  choices: BpmChoices;
  onChoices: (choices: BpmChoices) => void;
  onDecide: (accept: boolean, choices?: BpmSelection) => void;
}) {
  const [adjust, setAdjust] = useState(false);
  const [manual, setManual] = useState(false);
  if (manual && row.token) return <>
    <Btn sm disabled={disabled} onClick={() => setManual(false)}>Cancel manual entry</Btn>
    <BpmTapper disabled={disabled} onSave={track => onDecide(true, { track, head: 'stored', tail: 'stored' })} />
  </>;
  const readings = [
    { key: 'head', label: 'Head', stored: row.oldHead, proposed: row.head },
    { key: 'track', label: 'Track', stored: row.original, proposed: row.proposed },
    { key: 'tail', label: 'Tail', stored: row.oldTail, proposed: row.tail },
  ] as const;
  const options: { value: Choice; label: string; factor: number }[] = [
    { value: 'stored', label: 'Keep stored', factor: 1 },
    { value: 'proposed', label: 'Proposed', factor: 1 },
    { value: 'half', label: 'Half proposed', factor: .5 },
    { value: 'double', label: 'Double proposed', factor: 2 },
  ];
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <Btn sm disabled={disabled} onClick={() => onDecide(true, adjust ? choices : undefined)}>
        {adjust ? 'Accept selected' : row.token ? 'Accept changes' : 'Accept BPM'}
      </Btn>
      <Btn sm disabled={disabled} onClick={() => onDecide(false)}>Keep current</Btn>
      {row.token && <Btn sm disabled={disabled} onClick={() => {
        setAdjust(false);
        onChoices(defaultBpmChoices(row));
        setManual(true);
      }}>Enter or tap BPM</Btn>}
      {row.token && <Btn sm disabled={disabled} onClick={() => {
        if (adjust) onChoices(defaultBpmChoices(row));
        setAdjust(v => !v);
      }}>{adjust ? 'Hide adjustments' : 'Adjust BPMs'}</Btn>}
    </div>
    {adjust && row.token && <div className="flex w-full flex-wrap gap-3">
      {readings.map(r => <div key={r.key} className="flex flex-col gap-1 text-xs text-muted">
        <label className="flex flex-col gap-1">{r.label}
        <select className="border border-[var(--separator-strong)] bg-bg px-2 py-1 text-ink" value={choices[r.key]}
          disabled={disabled} onChange={e => onChoices({ ...choices, [r.key]: e.target.value as Choice })}>
          {options.map(o => {
            const value = o.value === 'stored' ? r.stored : r.proposed == null ? null : Math.round(r.proposed * o.factor * 10) / 10;
            const unavailable = o.value !== 'stored' && (value == null || value < 30 || value > 300);
            return <option key={o.value} value={o.value} disabled={unavailable}>
              {o.label}{value == null ? '' : ` · ${value} BPM`}
            </option>;
          })}
        </select></label>
      </div>)}
    </div>}
  </>;
}
