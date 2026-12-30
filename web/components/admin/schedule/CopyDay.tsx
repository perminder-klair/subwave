'use client';

import { useState } from 'react';
import { Button } from '../../ui/button';
import { DayPills, DayPresets, Mu, SlotMenu } from './bits';
import type { Schedule } from './lib';
import { DAYS, copyDay, dayName, diffCells, toggleDay } from './lib';

/** "Copy Monday onto Tue, Wed": one sentence, like the order form. It says how much
 *  it will change before it does, because it replaces whole days. */
export function CopyDay({ id, schedule, initialDay, onCopy, onClose }: {
  id: string;
  schedule: Schedule;
  initialDay: number;
  onCopy: (from: number, to: number[]) => void;
  onClose: () => void;
}) {
  const [from, setFrom] = useState(initialDay);
  const [to, setTo] = useState<number[]>([]);
  const changed = diffCells(schedule, copyDay(schedule, from, to));
  const note = to.length === 0
    ? 'Choose the days to replace'
    : changed === 0
      ? `Already the same as ${dayName(from)}`
      : `Changes ${changed} hour${changed === 1 ? '' : 's'}`;

  return (
    <div id={id} className="mx-5 mb-3 flex flex-wrap items-center gap-2 border border-ink bg-[var(--page-bg)] p-[15px] text-[14.5px] text-ink sm:mx-[30px]">
      <span>Copy</span>
      <SlotMenu
        ariaLabel="Day to copy"
        label={dayName(from)}
        options={DAYS.map(d => ({ key: String(d.key), label: d.name }))}
        onSelect={k => {
          setFrom(Number(k));
          setTo(cur => cur.filter(d => d !== Number(k)));
        }}
      />
      <span>onto</span>
      <DayPills
        selected={to}
        skip={from}
        onToggle={d => setTo(cur => (cur.length === 1 && cur[0] === d ? [] : toggleDay(cur, d)))}
      />
      <DayPresets selected={to} skip={from} onSelect={setTo} />
      <span className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <span role="status"><Mu className="mr-1 text-[9px]">{note}</Mu></span>
        <Button
          variant="accent"
          size="sm"
          className="min-h-9 sm:min-h-0"
          disabled={changed === 0}
          onClick={() => { onCopy(from, to); onClose(); }}
        >
          Copy day
        </Button>
        <Button variant="ghost" size="sm" className="min-h-9 sm:min-h-0" onClick={onClose}>
          Cancel
        </Button>
      </span>
    </div>
  );
}
