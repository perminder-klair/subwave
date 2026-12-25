import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import {
  PORTAL_PRICING_URL,
  PORTAL_REFUNDS_URL,
  PORTAL_TERMS_URL,
  PORTAL_WAITLIST_URL,
  type CloudCatalog,
} from '@/lib/cloud';
import Record from '../art/Record';
import DialFooter from '../landing/DialFooter';
import Masthead from '../landing/Masthead';
import PageStage from '../landing/PageStage';
import l from '../landing/landing.module.css';
import HandOver from './HandOver';
import HomeworkPad from './HomeworkPad';
import NameIt from './NameIt';
import TalkMeter from './TalkMeter';
import { buildStops } from './stops';
import c from './cloud.module.css';

// /cloud: the paid side of the project, in the landing page's language and on
// its three grounds. One idea runs through it: every plan is the same station,
// and what you pay for is how much of its homework you hand over. The free
// station is the first stop on that line and the page's last word.
//
// Every claim is one the portal makes too (subwave-brain: src/plans.ts, the
// portal's /pricing, /terms and /refunds). Prices and allowances come from its
// catalog (lib/cloud.ts), and with no catalog the page stands without them.

const usd = (v: number) => `$${v.toLocaleString('en-US')}`;

function Away({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener">
      {children}
    </a>
  );
}

export default function CloudPage({
  catalog,
  signupsOpen,
}: {
  catalog: CloudCatalog | null;
  signupsOpen: boolean;
}) {
  const stops = buildStops(catalog);
  const voiceHourUsd = catalog?.voiceHourUsd;
  const talks = stops.some((s) => (s.plan?.voiceHours ?? 0) > 0);
  const hosted = signupsOpen
    ? { label: 'Start a hosted station', href: PORTAL_PRICING_URL }
    : { label: 'Join the waitlist', href: PORTAL_WAITLIST_URL };

  return (
    <div className={l.page}>
      <a
        href="#cloud-main"
        className="sr-only z-50 bg-bg px-4 py-2 text-[12px] font-bold tracking-[0.18em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border focus:border-ink"
      >
        Skip to content
      </a>
      <Masthead />

      <main id="cloud-main" className={l.rhythm}>
        <section className={cn(l.sec, l.hot, c.hero)}>
          <div className={c.heroSay}>
            <h1 className={c.h1}>
              <span>Same station.</span> <span>Less homework.</span>
            </h1>
            <p className={l.lede}>
              SUB/WAVE is free to run yourself, and it stays that way. If you would rather not
              look after a language model, a voice or a whole server, hand that part to us.
            </p>
            <div className={c.acts}>
              <a href="#plans" className={l.btn}>
                See the plans <span aria-hidden="true">↓</span>
              </a>
              <Link href="/setup" className={l.btnPaper}>
                Run it yourself, free <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <HomeworkPad />
        </section>

        <section id="plans" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2}>Hand over as much as you like.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                It is the same software at every stop. What changes is who looks after which
                part. Pick one and watch it move.
              </p>
            </div>
            <HandOver
              stops={stops}
              voiceHourUsd={voiceHourUsd}
              ctas={{
                self: { label: 'Set one up', href: '/setup' },
                brain: { label: 'Get a DJ Brain key', href: PORTAL_PRICING_URL },
                hosted,
              }}
            />
          </div>
        </section>

        {talks && (
          <section id="talk" className={l.inkOuter}>
            <div className={cn(l.sec, l.inkInner)}>
              <div className={l.stack}>
                <div className={l.split}>
                  <h2 className={l.h2}>An hour is a lot of talking.</h2>
                  <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                    A voice hour is an hour of the DJ actually speaking, not an hour on air. Most
                    of radio is the records. Set how yours talks and see what it uses.
                  </p>
                </div>
                <TalkMeter stops={stops} voiceHourUsd={voiceHourUsd} />
              </div>
            </div>
          </section>
        )}

        <section id="hosted" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={cn(l.h2, c.balance)}>Name it. We&rsquo;ll build it.</h2>
              <p className={cn(l.lede, l.ledeNarrow)}>
                A hosted station gets an address of its own, and it is locked with a listener
                password from the first minute. Share the password with your people and they are
                in.
              </p>
            </div>
            <NameIt />
            <a href={hosted.href} target="_blank" rel="noopener" className={l.btn}>
              {hosted.label} <span aria-hidden="true">↗</span>
            </a>
          </div>
        </section>

        <section id="small-print" className={l.sec}>
          <div className={l.stack}>
            <h2 className={cn(l.h2, c.balance)}>The small print, printed large.</h2>
            <dl className={c.print}>
              <div>
                <dt>Seven days free.</dt>
                <dd>
                  Every plan starts with a trial. It needs a card, and nothing is charged until
                  the week is up. Cancel before then and it costs nothing.
                </dd>
              </div>
              <div>
                <dt>The music never stops.</dt>
                <dd>
                  When a month&rsquo;s voice hours run out, a plainer voice fills in until the
                  1st. We email you at 80%, before it happens.
                </dd>
              </div>
              <div>
                <dt>No surprise bills.</dt>
                <dd>
                  Extra voice hours {voiceHourUsd ? `are ${usd(voiceHourUsd)} each and ` : ''}stay
                  off until you turn them on. Going over your listening hours costs nothing and
                  never takes the stream down.
                </dd>
              </div>
              <div>
                <dt>Hosted stations are private.</dt>
                <dd>
                  They are for you and the people you invite, not for public broadcasting. You
                  bring the music and the right to play it, and no plan includes a music licence.{' '}
                  <Away href={PORTAL_TERMS_URL}>The terms ↗</Away>
                </dd>
              </div>
              <div>
                <dt>Leave when you like.</dt>
                <dd>
                  You keep what you have paid for to the end of the period. A hosted
                  station&rsquo;s settings and music are then kept for 30 days in case you come
                  back. <Away href={PORTAL_REFUNDS_URL}>Refunds ↗</Away>
                </dd>
              </div>
              <div>
                <dt>The till is next door.</dt>
                <dd>
                  Prices are in US dollars. Accounts, keys and checkout live on our other site,{' '}
                  <Away href={PORTAL_PRICING_URL}>my.getsubwave.com ↗</Away>
                </dd>
              </div>
            </dl>
          </div>
        </section>

        <section id="free" className={cn(l.sec, l.hot, l.poster)}>
          <Record className={l.posterRecord} />
          <div className={l.stack}>
            <h2 className={l.h2x}>Or do all the homework. It&rsquo;s free.</h2>
            <p className={l.lede}>
              The plans help pay for the project. The software is the same either way: complete,
              open source, and yours to run on your own box.
            </p>
            <div className={c.acts}>
              <Link href="/setup" className={l.btn}>
                Set up your own station <span aria-hidden="true">→</span>
              </Link>
              <a href="#plans" className={l.textLink}>
                Back to the plans
              </a>
            </div>
          </div>
        </section>
      </main>
      <DialFooter />
      <PageStage rootId="cloud-main" />
    </div>
  );
}
