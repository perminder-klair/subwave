'use client';

import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { onRadioGroupKeyDown } from '@/lib/radioKeys';
import l from '../landing/landing.module.css';
import HandOverFigure from './HandOverFigure';
import { PartIcon } from './parts';
import { PARTS, aroundTheClock, crateCount, type Stop, type StopId } from './stops';
import c from './cloud.module.css';

// "Hand over as much as you like": the plans as five stops on one line, from a
// station that is all yours to one that is all looked after. Picking a stop
// moves the parts in the drawing and says the same in the ledger under it, so
// the drawing itself is hidden from a screen reader.

type Interval = 'month' | 'year';
export type Cta = { label: string; href: string };

const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
const n = (v: number) => v.toLocaleString('en-US');

const SAYS: Record<StopId, { head: string; body: ReactNode }> = {
  self: {
    head: 'The whole thing, for nothing.',
    body: 'SUB/WAVE is open source and complete. Ollama and Piper run on your own box, so the DJ can think and talk without an account anywhere.',
  },
  brain: {
    head: 'Keep your server. Rent the brain.',
    body: 'One key for the model that picks the tracks and writes the links. No graphics card, no provider account. Your station speaks with its own voice.',
  },
  'brain-voice': {
    head: 'Rent the voice too.',
    body: 'The same key, and now the links are read out in the studio voice. The station and the music stay on your box.',
  },
  base: {
    head: 'No server at all.',
    body: (
      <>
        We run the whole station at <span className={c.whole}>your-name.subw.app</span>, keep it
        updated and back up its settings every night. You bring the music and listen.
      </>
    ),
  },
  premium: {
    head: 'The same, with more room.',
    body: 'Everything in Hosted, for a bigger library, a DJ with more to say and more people tuned in.',
  },
};

function included(stop: Stop, voiceHourUsd?: number): string[] {
  const p = stop.plan;
  if (stop.id === 'self') return ['Every feature, nothing held back', 'Any model and any voice you like'];
  if (!p) return [];
  return [
    p.storageGb ? `${n(p.storageGb)} GB for your music` : null,
    p.voiceHours > 0 ? `${n(p.voiceHours)} hours of DJ voice a month` : 'Fair use, one station',
    p.listeningHours
      ? `${n(p.listeningHours)} listening hours a month, about ${n(aroundTheClock(p.listeningHours))} people around the clock`
      : null,
    p.voiceHours > 0 && voiceHourUsd ? `Extra voice hours ${usd(voiceHourUsd)} each, off until you turn them on` : null,
  ].filter((v): v is string => v !== null);
}

export default function HandOver({
  stops,
  voiceHourUsd,
  ctas,
}: {
  stops: Stop[];
  voiceHourUsd?: number;
  ctas: { self: Cta; brain: Cta; hosted: Cta };
}) {
  const [picked, setPicked] = useState<StopId>('brain');
  const [interval, setInterval] = useState<Interval>('month');
  const stop = stops.find((s) => s.id === picked) ?? stops[0];
  if (!stop) return null;

  const yearly = stops.some((s) => s.plan?.annual);
  const priceOf = (s: Stop) => {
    if (s.id === 'self') return { amount: '$0', per: 'free' };
    if (!s.plan) return null;
    return interval === 'year' && s.plan.annual
      ? { amount: usd(s.plan.usd.year), per: 'a year' }
      : { amount: usd(s.plan.usd.month), per: 'a month' };
  };

  const price = priceOf(stop);
  const baseGb = stops.find((s) => s.id === 'base')?.plan?.storageGb;
  const cta = stop.id === 'self' ? ctas.self : stop.ours.includes('server') ? ctas.hosted : ctas.brain;
  const away = cta.href.startsWith('http');
  const says = SAYS[stop.id];

  return (
    <div className={c.hand}>
      {yearly && (
        <div role="group" aria-label="How often you pay" className={c.pay}>
          <button type="button" aria-pressed={interval === 'month'} onClick={() => setInterval('month')}>
            Pay monthly
          </button>
          <button type="button" aria-pressed={interval === 'year'} onClick={() => setInterval('year')}>
            Yearly, two months free
          </button>
        </div>
      )}

      <div role="radiogroup" aria-label="Plans" className={c.stops} onKeyDown={onRadioGroupKeyDown}>
        {stops.map((s) => {
          const p = priceOf(s);
          const on = s.id === stop.id;
          return (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={c.stop}
              onClick={() => setPicked(s.id)}
            >
              <span className={c.stopName}>{s.name}</span>
              {p && (
                <span className={c.stopPrice}>
                  <b>{p.amount}</b> {p.per}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className={c.scene}>
        <div className={c.floors}>
          <HandOverFigure ours={stop.ours} crates={stop.plan ? crateCount(stop.plan.storageGb, baseGb) : 1} />
          <div className={c.places} aria-hidden="true">
            <span>Your place</span>
            <span>Our place</span>
          </div>
        </div>

        <div className={c.readout}>
          <h3 className={l.h3} aria-live="polite">
            {says.head}
          </h3>
          <p className={cn(l.lede, l.soft)}>{says.body}</p>
          <ul className={c.gets}>
            {included(stop, voiceHourUsd).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <a
            href={cta.href}
            className={l.btn}
            {...(away ? { target: '_blank', rel: 'noopener' } : {})}
          >
            {cta.label} <span aria-hidden="true">{away ? '↗' : '→'}</span>
          </a>
          <p className={c.note}>
            {stop.id === 'self'
              ? 'No card, no account, no trial to end.'
              : price
                ? `7 days free, then ${price.amount} ${price.per}. Card needed to start.`
                : '7 days free. Prices are at the checkout.'}
          </p>
        </div>
      </div>

      <ul className={c.ledger} aria-label={`Who looks after what on ${stop.name}`}>
        {PARTS.map((p) => {
          const ours = stop.ours.includes(p.id);
          // The music is always the operator's; hosting only stores it.
          const kept = p.id === 'records' && ours;
          return (
            <li key={p.id} data-ours={(ours && !kept) || undefined}>
              <PartIcon part={p.id} className={c.icon} />
              <span className={c.job}>
                <b>{p.name}</b>
                <span>{kept ? 'You bring them. We store them.' : p.job}</span>
              </span>
              <span className={c.who}>{ours && !kept ? 'Us' : 'You'}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
