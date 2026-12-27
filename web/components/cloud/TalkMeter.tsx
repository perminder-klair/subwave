'use client';

import { useId, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import l from '../landing/landing.module.css';
import { judgeTalk, talkHours, type Stop, type Verdict } from './stops';
import c from './cloud.module.css';

// What a voice hour is, by example. Two sliders say how a station talks; the
// day above them shows how little of it is speech, and each plan with a voice
// says whether it covers the month. The minutes an hour are the reader's to
// set: how much a DJ talks depends on its persona, so no figure is claimed.

const usd = (v: number) => `$${v.toLocaleString('en-US')}`;
const hrs = (v: number) => `${v.toLocaleString('en-US')} ${v === 1 ? 'hour' : 'hours'}`;

function verdictText(v: Verdict): string {
  if (v.kind === 'fits') return v.spare > 0 ? `Covered, ${hrs(v.spare)} to spare` : 'Covered, to the hour';
  if (v.kind === 'beyond') return 'More talk than this plan is made for';
  return v.usd === null
    ? `${hrs(v.over)} over`
    : `${hrs(v.over)} over: about ${usd(v.usd)} extra, or a plainer voice until the 1st`;
}

function PlanBar({ stop, need, voiceHourUsd }: { stop: Stop; need: number; voiceHourUsd?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const has = stop.plan?.voiceHours ?? 0;
  const v = judgeTalk(need, has, voiceHourUsd);
  useDynamicStyle(ref, { '--used': Math.min(1, need / has) });
  return (
    <li data-kind={v.kind}>
      <span className={c.barName}>
        <b>{stop.name}</b> {hrs(has)}
      </span>
      <span ref={ref} className={c.bar} aria-hidden="true" />
      <span className={c.verdict}>{verdictText(v)}</span>
    </li>
  );
}

export default function TalkMeter({ stops, voiceHourUsd }: { stops: Stop[]; voiceHourUsd?: number }) {
  const [minutes, setMinutes] = useState(2);
  const [hours, setHours] = useState(12);
  const id = useId();
  const day = useRef<HTMLDivElement>(null);
  useDynamicStyle(day, { '--talk': minutes / 60 });

  const need = talkHours(minutes, hours);
  const voiced = stops.filter((s) => (s.plan?.voiceHours ?? 0) > 0);
  // The working hours end at midnight: an evening station, as it grows.
  const from = Math.max(0, 24 - hours);

  return (
    <div className={c.talk}>
      <div className={c.talkLeft}>
        <div ref={day} className={c.day} aria-hidden="true">
          {Array.from({ length: 24 }, (_, h) => (
            <i key={h} data-on={h >= from || undefined} />
          ))}
        </div>
        <p className={c.dayNote} aria-hidden="true">
          <span>Midnight</span>
          <span>Each bar is an hour. The red is the DJ talking.</span>
          <span>Midnight</span>
        </p>

        <div className={c.dials}>
          <label htmlFor={`${id}-m`}>
            <span>The DJ talks for</span>
            <b>
              {minutes} {minutes === 1 ? 'minute' : 'minutes'} an hour
            </b>
          </label>
          <input
            id={`${id}-m`}
            type="range"
            min={1}
            max={5}
            step={0.5}
            value={minutes}
            aria-valuetext={`${minutes} minutes an hour`}
            onChange={(e) => setMinutes(Number(e.target.value))}
          />
          <label htmlFor={`${id}-h`}>
            <span>And is working for</span>
            <b>
              {hours} {hours === 1 ? 'hour' : 'hours'} a day
            </b>
          </label>
          <input
            id={`${id}-h`}
            type="range"
            min={1}
            max={24}
            step={1}
            value={hours}
            aria-valuetext={`${hours} hours a day`}
            onChange={(e) => setHours(Number(e.target.value))}
          />
        </div>
      </div>

      <div className={c.talkRight}>
        <p className={c.sum} aria-live="polite">
          <b>{need.toLocaleString('en-US')}</b>
          <span>voice {need === 1 ? 'hour' : 'hours'} a month</span>
        </p>
        <ul className={c.bars}>
          {voiced.map((s) => (
            <PlanBar key={s.id} stop={s} need={need} voiceHourUsd={voiceHourUsd} />
          ))}
        </ul>
        <p className={cn(l.lede, l.soft)}>
          <strong>Nobody listening? Save the breath.</strong> Turn on &ldquo;Pause DJ when
          empty&rdquo; in the station&rsquo;s settings, and only the hours with someone tuned in
          count.
        </p>
      </div>
    </div>
  );
}
