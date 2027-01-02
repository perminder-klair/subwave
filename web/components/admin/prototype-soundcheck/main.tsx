// PROTOTYPE, throwaway. Question: does a guided Soundcheck with DJ Doc feel
// helpful, or like a long form? Two structures over one set of rules:
//   #talk  he asks one thing at a time, then shows a plan
//   #desk  every question on one screen, and the plan changes as you touch it
// Everything is fake and in memory. Nothing talks to a station.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, ChevronLeft, Copy, Pause, Play, RotateCcw, Undo2, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import LiveBuddy, { type PokePart } from '../../booth-buddy/LiveBuddy';
import { SpeechBubble, usePassingLine } from '../../booth-buddy/SpeechBubble';
import type { BuddyMood } from '../../booth-buddy/looks';
import { ChoiceCards } from '../../onboarding/ChoiceCards';
import DoctorRig from '../DoctorRig';
import { pokeLine, plural } from '../doctor-lines';
import { EXPECTED_SECTIONS, partOfSection } from '../doctor-rig';
import type { DoctorReport } from '../doctor-queries';
import { MACHINES, facts, plan, questionsFor, type Answers, type ClipId, type HandJob, type Machine, type Plan, type QuestionId, type Suggestion } from './rules';
import { useClip, type Clip } from './sound';

type Layout = 'talk' | 'desk';
type Step = 'hello' | 'looking' | 'looked' | 'ask' | 'plan' | 'applying' | 'done';
const LOOK_MS = 420;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const layoutFromHash = (): Layout => (location.hash === '#desk' ? 'desk' : 'talk');

const fakeReport = (n: number): DoctorReport => ({
  t: '', counts: { ok: n, warn: 0, fail: 0, skip: 0 },
  sections: EXPECTED_SECTIONS.slice(0, n).map(name => ({ name, findings: [{ label: name, status: 'ok' as const }] })),
});

const PAIRS: Record<NonNullable<Suggestion['hear']>, { ask: string; a: ClipId; b: ClipId; fresh: 'a' | 'b'; old: string; neu: string }> = {
  voice: { ask: 'Same words, two voices. Which would you rather listen to?', a: 'voice-kokoro', b: 'voice-piper', fresh: 'a', old: 'Piper, the voice you have now', neu: 'Kokoro, the new one' },
  beds: { ask: 'Same link, twice. Which sounds more like radio?', a: 'bed-off', b: 'bed-on', fresh: 'b', old: 'no music underneath, as it is now', neu: 'music underneath, the new one' },
  stems: { ask: 'The same two songs, mixed two ways. Which do you like?', a: 'mix-stems', b: 'mix-plain', fresh: 'a', old: 'a plain fade', neu: 'the stem mix' },
};

function App() {
  const [layout, setLayout] = useState<Layout>(layoutFromHash);
  const [machineId, setMachineId] = useState<Machine['id']>('mini');
  const [run, setRun] = useState(0);
  useEffect(() => {
    const on = () => { setLayout(layoutFromHash()); setRun(r => r + 1); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const machine = MACHINES.find(m => m.id === machineId)!;
  return (
    <div className="admin-root min-h-screen pb-40 sm:pb-28">
      <header className="border-b border-ink bg-bar">
        <div className="mx-auto flex max-w-6xl items-baseline gap-3 px-4 py-3 sm:px-6">
          <span className="font-display text-lg font-bold">SUB/WAVE</span>
          <span className="text-sm text-muted">DJ Doc</span>
          <span className="text-sm text-muted" aria-hidden="true">/</span>
          <h1 className="m-0 text-sm font-bold">Soundcheck</h1>
        </div>
      </header>
      <Soundcheck key={`${layout}-${machineId}-${run}`} layout={layout} machine={machine} onAgain={() => setRun(r => r + 1)} />
      <PrototypeBar layout={layout} machineId={machineId} onMachine={setMachineId} onRestart={() => setRun(r => r + 1)} />
    </div>
  );
}

function Soundcheck({ layout, machine, onAgain }: { layout: Layout; machine: Machine; onAgain: () => void }) {
  const clip = useClip();
  const [step, setStep] = useState<Step>('hello');
  const [seen, setSeen] = useState(0);
  const [answers, setAnswers] = useState<Answers>({});
  const [at, setAt] = useState(0);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [applied, setApplied] = useState<Suggestion[]>([]);
  const [ticked, setTicked] = useState(0);
  const [found, setFound] = useState<ReadonlySet<string>>(new Set());
  const [pointed, setPointed] = useState<string | null>(null);
  const [aside, setAside] = useState<string | null>(null);
  const [poked, say] = usePassingLine(3200);
  const onPoke = useCallback((p: PokePart, n: number) => say(pokeLine(p, n)), [say]);
  const timers = useRef<number[]>([]);
  const later = (ms: number, f: () => void) => timers.current.push(window.setTimeout(f, ms));
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const questions = useMemo(() => questionsFor(machine), [machine]);
  const q = questions[at]!;
  const thePlan = useMemo(() => plan(machine, answers), [machine, answers]);
  const chosen = thePlan.ready.filter(s => !skipped.has(s.id));
  const allFacts = facts(machine, answers.gpu);
  const part = EXPECTED_SECTIONS[seen] ? partOfSection(EXPECTED_SECTIONS[seen]!) : null;

  // A new screen starts at its top, with the focus on its heading.
  const stage = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const h = stage.current?.querySelector<HTMLElement>('[data-head]');
    h?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
  }, [step, at]);

  const look = () => {
    setStep('looking');
    EXPECTED_SECTIONS.forEach((_, i) => later(LOOK_MS * (i + 1), () => setSeen(i + 1)));
    later(LOOK_MS * EXPECTED_SECTIONS.length + 250, () => setStep('looked'));
  };
  const answer = (id: QuestionId, value: string | undefined) => {
    setAnswers(a => ({ ...a, [id]: value }));
    const line = questions.find(x => x.id === id)?.options.find(o => o.value === value)?.says;
    if (line) say(line);
  };
  const next = () => {
    clip.stop();
    setAside(null);
    if (at < questions.length - 1) setAt(at + 1);
    else setStep('plan');
  };
  const back = () => {
    clip.stop();
    if (at > 0) setAt(at - 1);
    else setStep('looked');
  };
  const skip = (id: string, on: boolean) => setSkipped(s => {
    const n = new Set(s);
    if (on) n.add(id); else n.delete(id);
    return n;
  });
  const apply = () => {
    clip.stop();
    setPointed(null);
    setApplied(chosen);
    setTicked(0);
    setStep('applying');
    chosen.forEach((_, i) => later(330 * (i + 1), () => setTicked(i + 1)));
    later(330 * chosen.length + (chosen.some(c => c.restart) ? 2100 : 500), () => setStep('done'));
  };

  // Pointing at another card ends what he was saying about the last one.
  const pointAt = (id: string | null) => {
    if (id && id !== pointed) setAside(null);
    if (id) setPointed(id);
  };
  const pointedItem = pointed ? thePlan.ready.find(s => s.id === pointed) ?? thePlan.hands.find(h => h.id === pointed) : null;
  const line = poked ?? aside ?? (() => {
    switch (step) {
      case 'hello': return layout === 'desk' ? 'Let me look round first. Then the desk is yours.' : 'Let’s get this station sounding like yours.';
      case 'looking': return { brain: 'How fast is this brain of yours?', crate: 'Nice crate. Flipping through…', mix: 'Ear to the mix…', voice: 'One two, one two…', extras: 'Having a look round the back…' }[part ?? 'extras'];
      case 'looked': return allFacts.some(f => f.guess) ? 'Got most of it. One thing I can’t see from in here.' : 'Got what I need. Just a few questions.';
      case 'ask': return pointedItem ? pointedItem.because : layout === 'desk' ? 'Move anything. The plan follows.' : q.help;
      case 'plan': return pointedItem ? pointedItem.because : `${plural(thePlan.ready.length, 'thing')} I’d switch on. Point at one and I’ll say why.`;
      case 'applying': return ticked < applied.length ? 'Hands off the faders…' : 'One quick restart of the mixer…';
      case 'done': return applied.length ? 'Now that sounds like a station.' : 'Nothing changed. I’m here if you want me.';
    }
  })();
  const mood: BuddyMood = clip.playing ? 'listening'
    : step === 'looking' ? 'listening' : step === 'applying' ? 'thinking' : step === 'done' ? 'happy'
    : step === 'looked' && allFacts.some(f => f.guess) ? 'curious' : poked ? 'happy' : 'content';
  const lookAt = step === 'looking' && part ? `[data-rig-part="${part}"]` : pointed ? `[data-item="${pointed}"]` : null;

  const planView = (
    <PlanView p={thePlan} skipped={skipped} onSkip={skip} onPoint={pointAt} clip={clip} onPick={setAside} />
  );
  const applyBar = (
    <div className="mt-6 flex flex-wrap items-center gap-3 border border-ink bg-bar px-4 py-3">
      <p className="m-0 mr-auto text-[15px]">
        <b>{plural(chosen.length, 'change')}</b>
        <span className="text-muted">{chosen.some(c => c.restart) ? '. Listeners hear one short gap while the mixer restarts.' : '. Listeners won’t hear a gap.'}</span>
      </p>
      <Big tone="accent" onClick={apply} disabled={!chosen.length}>{chosen.length ? `Make ${plural(chosen.length, 'change')}` : 'Nothing picked'}</Big>
    </div>
  );

  return (
    <main className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-10 lg:py-10">
      <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start">
        <div className="flex flex-row items-center gap-3 lg:flex-col lg:items-start lg:gap-5">
          <div className="order-2 min-w-0 lg:order-1"><DocSays line={line} /></div>
          <div className="order-1 flex-none lg:order-2 lg:self-center">
            <LiveBuddy mood={mood} size={window.innerWidth < 640 ? 84 : 132} full playful restYaw={24} lookAt={lookAt} onPoke={onPoke} bpm={clip.playing?.startsWith('mix') ? 120 : null} className="max-lg:-ml-2" />
          </div>
        </div>
        {step !== 'hello' && step !== 'looking' && <Knows rows={allFacts} answers={answers} machine={machine} />}
      </aside>

      <div ref={stage} className="min-w-0">
        {(step === 'hello' || step === 'looking' || step === 'looked') && (
          <section>
            <Head title={step === 'hello' ? 'Two minutes, and your station is set up for your machine' : step === 'looking' ? 'Looking round your station' : 'Here’s what I can see'}>
              {step === 'hello' && <>SUB/WAVE has over 160 settings. DJ Doc checks what your machine can do, asks {questions.length === 6 ? 'six' : 'five'} plain questions, and picks out the few worth changing. Nothing changes until you say so.</>}
              {step === 'looking' && 'He only reads. Nothing is being changed.'}
              {step === 'looked' && 'Anything wrong? You can put it right as we go.'}
            </Head>
            {step !== 'looked' && (
              <div className="-mt-1 mb-4">
                {step === 'hello' ? <Big tone="accent" onClick={look}>Start the soundcheck</Big>
                  : <Big onClick={() => { timers.current.forEach(clearTimeout); setSeen(EXPECTED_SECTIONS.length); setStep('looked'); }}>Skip ahead</Big>}
              </div>
            )}
            {step === 'looked' ? (
              <dl className="m-0 grid gap-px border border-ink bg-[var(--soft-border)] sm:grid-cols-2">
                {allFacts.map(f => (
                  <div key={f.label} className="bg-[var(--card-bg)] px-4 py-3">
                    <dt className="text-[13px] text-muted">{f.label}</dt>
                    <dd className={cn('m-0 text-[15px] font-bold', f.guess && 'text-[var(--accent)]')}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <div className="mx-auto max-w-lg pt-2">
                <DoctorRig report={step === 'hello' ? null : fakeReport(seen)} review={null} running={step === 'looking'} jumps={false} />
              </div>
            )}
            {step === 'looked' && <div className="mt-8"><Big tone="accent" onClick={() => setStep('ask')}>{layout === 'desk' ? 'Open the desk' : 'Ask me'}</Big></div>}
          </section>
        )}

        {step === 'ask' && layout === 'talk' && (
          <section>
            <Progress n={questions.length} at={at} labels={questions.map(x => x.short)} />
            <Head title={q.ask} />
            <div className="[&_.text-xs]:text-[14px] [&_[role=radiogroup]>div:not(.bg-accent-soft)]:border-[var(--ink-faint)] [&_[role=radiogroup]>div:not(.bg-accent-soft):hover]:border-ink">
            <ChoiceCards
              label={q.ask}
              value={answers[q.id] ?? ''}
              columns={q.options.length === 3 ? 3 : 2}
              onChange={v => answer(q.id, v)}
              options={q.options.map(o => ({ value: o.value, title: o.title, body: o.body, aside: o.clip && <PlayBtn clip={clip} id={o.clip} what={o.title} /> }))}
            />
            </div>
            {clip.failed && <SoundOff />}
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Big onClick={back}><ChevronLeft aria-hidden="true" />Back</Big>
              <Big tone="accent" onClick={next} disabled={!answers[q.id]}>{at === questions.length - 1 ? 'Show me the plan' : 'Next'}</Big>
              <button type="button" className={LINK} onClick={() => { answer(q.id, undefined); next(); }}>Not sure, you decide</button>
            </div>
          </section>
        )}

        {step === 'ask' && layout === 'desk' && (
          <section>
            <Head title="Set the desk">Anything you leave alone counts as “not sure”, and he plays it safe.</Head>
            <div className="grid gap-x-8 gap-y-5 border border-ink bg-[var(--card-bg)] p-4 sm:p-5 md:grid-cols-2">
              {questions.map(x => (
                <fieldset key={x.id} className="m-0 min-w-0 border-0 p-0">
                  <legend className="mb-2 p-0 text-[15px] font-bold">{x.ask}</legend>
                  <div className="flex flex-wrap">
                    {x.options.map(o => {
                      const on = answers[x.id] === o.value;
                      return (
                        <button key={o.value} type="button" aria-pressed={on} onClick={() => answer(x.id, on ? undefined : o.value)}
                          className={cn('-mt-px -ml-px min-h-11 flex-1 cursor-pointer border border-ink px-3 py-2 text-[13px] leading-tight font-bold first:ml-0 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-[var(--accent)]', on ? 'bg-ink text-bg' : 'bg-transparent text-ink hover:bg-[var(--ink-soft)]')}>
                          {o.title}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
            <h2 className="mt-9 mb-3 font-display text-2xl font-bold">Your plan, as it stands</h2>
            {planView}
            {applyBar}
          </section>
        )}

        {step === 'plan' && (
          <section>
            <Head title="Here’s what I’d switch on">Everything is picked already. Take out what you don’t fancy.</Head>
            {planView}
            {applyBar}
            <button type="button" className={cn(LINK, 'mt-4')} onClick={() => { setAt(questions.length - 1); setStep('ask'); }}>Change an answer</button>
          </section>
        )}

        {step === 'applying' && (
          <section aria-live="polite">
            <Head title="Making your changes" />
            <ul className="m-0 list-none border border-ink bg-[var(--card-bg)] p-0">
              {applied.map((s, i) => (
                <li key={s.id} className={cn('flex items-center gap-3 border-b border-soft-border px-4 py-3 last:border-0', i >= ticked && 'text-muted')}>
                  <span className={cn('grid size-5 flex-none place-items-center border', i < ticked ? 'border-ink bg-ink text-bg' : 'border-dashed border-ink')}>{i < ticked && <Check className="size-3.5" aria-hidden="true" />}</span>
                  <span className="text-[15px] font-bold">{s.title}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {step === 'done' && (
          <Receipt
            applied={applied} hands={thePlan.hands} found={found}
            onFound={h => { setFound(f => new Set(f).add(h.id)); say(h.found); }}
            onUndo={id => { setApplied(l => (id ? l.filter(s => s.id !== id) : [])); say(id ? 'Put back the way it was.' : 'All of it, back as it was.'); }}
            onAdd={s => {
              // Stem mixes only run for a presenter in DJ mode, so they bring it along.
              const dj = thePlan.ready.find(x => x.id === 'djmode');
              const bring = s.id === 'stems' && dj && !applied.some(x => x.id === 'djmode');
              setApplied(l => [...l, ...(bring ? [dj] : []), s]);
              say(bring ? 'That’s on. It needs DJ mode, so I switched that on too.' : 'Good choice. That’s on.');
            }}
            skippedCount={thePlan.ready.length - chosen.length} onAgain={onAgain} onSay={say} clip={clip} onPick={setAside}
          />
        )}
      </div>
    </main>
  );
}

const LINK = 'min-h-11 cursor-pointer border-0 bg-transparent px-1 text-[14px] text-ink underline decoration-[var(--ink-faint)] underline-offset-4 hover:decoration-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]';

function Big({ tone, ...p }: { tone?: 'accent'; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return <Button type="button" variant={tone ?? 'default'} className="min-h-11 px-5 text-[14px] tracking-normal normal-case" {...p} />;
}

function Head({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <h2 data-head tabIndex={-1} className="m-0 max-w-[22ch] font-display text-[30px] leading-[1.1] font-bold text-balance outline-none sm:text-[38px]">{title}</h2>
      {children && <p className="mt-3 mb-0 max-w-[62ch] text-[16px] leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

// The repo's bubble, with its tail where this layout needs it: at his side on a
// phone, above his head on anything wide.
function DocSays({ line }: { line: string }) {
  return (
    <SpeechBubble line={line} className={cn(
      'lg:min-h-[76px] lg:w-[17rem]',
      'max-lg:before:top-1/2 max-lg:before:bottom-auto max-lg:before:-left-[5.5px] max-lg:before:-mt-1.5 max-lg:before:ml-0 max-lg:before:border-r-0 max-lg:before:border-l',
      'lg:before:top-auto lg:before:-bottom-[5.5px] lg:before:left-1/2 lg:before:mt-0 lg:before:-ml-1.5 lg:before:border-r lg:before:border-b lg:before:border-l-0',
    )} />
  );
}

function Knows({ rows, answers, machine }: { rows: ReturnType<typeof facts>; answers: Answers; machine: Machine }) {
  const said = questionsFor(machine).filter(q => q.id !== 'gpu' && answers[q.id]).map(q => ({ label: q.short, value: q.options.find(o => o.value === answers[q.id])!.title }));
  return (
    <details className="mt-6 border-t border-ink pt-3" open={window.innerWidth >= 1024}>
      <summary className="min-h-8 cursor-pointer text-[14px] font-bold">What he knows</summary>
      <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
        {[...rows, ...said].map(f => (
          <div key={f.label} className="contents">
            <dt className="text-muted">{f.label}</dt>
            <dd className="m-0">{f.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Progress({ n, at, labels }: { n: number; at: number; labels: string[] }) {
  return (
    <div className="mb-6">
      <div className="flex gap-1.5" aria-hidden="true">{labels.map((l, i) => <span key={l} className={cn('h-1.5 flex-1', i <= at ? 'bg-[var(--accent)]' : 'bg-[color-mix(in_oklab,var(--ink)_18%,transparent)]')} />)}</div>
      <p className="mt-2 mb-0 text-[14px] text-muted">Question {at + 1} of {n}</p>
    </div>
  );
}

function PlayBtn({ clip, id, what, label = 'Hear it' }: { clip: Clip; id: ClipId; what: string; label?: string }) {
  const on = clip.playing === id;
  return (
    <button type="button" onClick={() => clip.toggle(id)} aria-label={on ? `Stop ${what}` : `${label}: ${what}`}
      className={cn('inline-flex min-h-11 cursor-pointer items-center gap-2 border border-ink px-3 text-[13px] font-bold focus-visible:outline-2 focus-visible:outline-[var(--accent)]', on ? 'bg-ink text-bg' : 'bg-transparent text-ink hover:bg-[var(--ink-soft)]')}>
      {on ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}{on ? 'Stop' : label}
    </button>
  );
}
const SoundOff = () => <p role="alert" className="mt-3 mb-0 text-[14px] text-[var(--destructive)]">Your browser wouldn’t play that. Try pressing it again.</p>;

interface PlanProps { skipped: ReadonlySet<string>; onSkip: (id: string, on: boolean) => void; onPoint: (id: string | null) => void; clip: Clip; onPick: (line: string | null) => void }

function PlanView({ p, ...rest }: PlanProps & { p: Plan }) {
  return (
    <>
      <div className="grid gap-2">{p.ready.map(s => <Item key={s.id} s={s} {...rest} on={!rest.skipped.has(s.id)} />)}</div>
      {p.hands.length > 0 && (
        <>
          <h3 className="mt-8 mb-1 font-display text-xl font-bold">These need you</h3>
          <p className="mt-0 mb-3 text-[15px] text-muted">A button can’t do them. I’ll show you how once the rest is done.</p>
          <div className="grid gap-3">
            {p.hands.map(h => (
              <article key={h.id} data-item={h.id} onPointerEnter={() => rest.onPoint(h.id)} onPointerLeave={() => rest.onPoint(null)} className="border border-dashed border-ink px-4 py-3">
                <h4 className="m-0 font-display text-lg font-bold">{h.title}</h4>
                <p className="mt-1 mb-0 text-[15px]">{h.what}{h.unlocks && <> Then I can switch on <b>{h.unlocks.title.toLowerCase()}</b>.</>}</p>
              </article>
            ))}
          </div>
        </>
      )}
      <div className="mt-8 border-t border-ink">
        <Fold title={`Left out on purpose (${p.held.length})`} rows={p.held} />
        <Fold title={`Already right (${p.already.length})`} rows={p.already} />
      </div>
    </>
  );
}

function Fold({ title, rows }: { title: string; rows: { title: string; why: string }[] }) {
  return (
    <details className="border-b border-ink">
      <summary className="cursor-pointer py-3 text-[15px] font-bold">{title}</summary>
      <ul className="m-0 grid list-none gap-3 p-0 pb-4">
        {rows.map(r => <li key={r.title} className="text-[15px]"><b>{r.title}.</b> <span className="text-muted">{r.why}</span></li>)}
      </ul>
    </details>
  );
}

function Item({ s, on, onSkip, onPoint, clip, onPick }: { s: Suggestion; on: boolean } & Omit<PlanProps, 'skipped'>) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
  return (
    <article data-item={s.id} onPointerEnter={() => onPoint(s.id)} onPointerLeave={() => onPoint(null)} onFocus={() => onPoint(s.id)} onBlur={() => onPoint(null)}
      className={cn('border bg-[var(--card-bg)]', on ? 'border-ink' : 'border-dashed border-[var(--ink-faint)]')}>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3 px-4 py-3">
        <div className="min-w-0 flex-[1_1_320px]">
          <h3 className={cn('m-0 font-display text-lg leading-snug font-bold', !on && 'text-muted')}>{s.title}</h3>
          <p className={cn('mt-0.5 mb-0 text-[15px] leading-normal', !on && 'text-muted')}>{s.what}</p>
          <p className="mt-2 mb-0 flex flex-wrap items-center gap-x-2 text-[14px]">
            <span className="text-muted line-through">{s.from}</span><span aria-label="becomes">→</span><b>{s.to}</b>
            <button type="button" aria-expanded={why} aria-label={`Why: ${s.title}`} onClick={() => setWhy(!why)} className={cn(LINK, '-my-2 ml-1')}>{why ? 'Less' : 'Why?'}</button>
          </p>
          {why && (
            <dl className="m-0 mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px]">
              <dt className="text-muted">Why you</dt><dd className="m-0">{s.because}</dd>
              <dt className="text-muted">The cost</dt><dd className="m-0">{s.costs.join('. ')}{s.restart ? '. Needs a mixer restart' : ''}.</dd>
              <dt className="text-muted">Found in</dt><dd className="m-0">{s.where}</dd>
            </dl>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {s.hear && (
            <button type="button" aria-expanded={open} onClick={() => { clip.stop(); onPick(null); setOpen(!open); }}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 border border-ink bg-transparent px-3 text-[14px] font-bold hover:bg-[var(--ink-soft)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
              {open ? <X className="size-4" aria-hidden="true" /> : <Volume2 className="size-4" aria-hidden="true" />}{open ? 'Close' : 'Hear it'}
            </button>
          )}
          <button type="button" aria-pressed={on} aria-label={`Use: ${s.title}`} onClick={() => onSkip(s.id, on)}
            className={cn('inline-flex min-h-11 min-w-[104px] cursor-pointer items-center justify-center gap-2 border border-ink px-3 text-[14px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]', on ? 'bg-ink text-bg' : 'bg-transparent text-ink hover:bg-[var(--ink-soft)]')}>
            {on ? <><Check className="size-4" aria-hidden="true" />Use it</> : 'Skipped'}
          </button>
        </div>
      </div>
      {open && s.hear && <Listen pair={s.hear} clip={clip} onChoose={(fresh, line) => { onSkip(s.id, !fresh); onPick(line); }} />}
    </article>
  );
}

/** Two sounds with no names on them, so the pick is by ear. */
function Listen({ pair, clip, onChoose }: { pair: NonNullable<Suggestion['hear']>; clip: Clip; onChoose: (fresh: boolean, line: string) => void }) {
  const p = PAIRS[pair];
  const [picked, setPicked] = useState<'a' | 'b' | null>(null);
  const choose = (k: 'a' | 'b') => {
    clip.stop();
    setPicked(k);
    onChoose(k === p.fresh, k === p.fresh ? 'Good ears. That’s the new one, so it’s on the list.' : 'You prefer what you’ve got. I’ll leave it alone.');
  };
  return (
    <div className="border-t border-ink bg-[var(--accent-soft)] p-4">
      <p className="mt-0 mb-3 text-[15px] font-bold">{p.ask}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(['a', 'b'] as const).map(k => (
          <div key={k} className={cn('flex flex-wrap items-center gap-2 border bg-[var(--card-bg)] p-3', picked === k ? 'border-2 border-[var(--accent)]' : 'border-ink')}>
            <span className="w-6 font-display text-2xl font-bold">{k.toUpperCase()}</span>
            <PlayBtn clip={clip} id={p[k]} what={k.toUpperCase()} label="Play" />
            <button type="button" className={LINK} onClick={() => choose(k)}>I prefer {k.toUpperCase()}</button>
            {picked && <p className="m-0 w-full text-[14px] text-muted">{k === p.fresh ? `That’s ${p.neu}.` : `That’s ${p.old}.`}</p>}
          </div>
        ))}
      </div>
      {clip.failed && <SoundOff />}
    </div>
  );
}

function Receipt({ applied, hands, found, onFound, onUndo, onAdd, skippedCount, onAgain, onSay, clip, onPick }: {
  applied: Suggestion[]; hands: HandJob[]; found: ReadonlySet<string>; onFound: (h: HandJob) => void; onUndo: (id: string | null) => void;
  onAdd: (s: Suggestion) => void; skippedCount: number; onAgain: () => void; onSay: (l: string) => void; clip: Clip; onPick: (l: string | null) => void;
}) {
  return (
    <section>
      <Head title={applied.length ? 'Done. Here’s what changed' : 'Nothing is changed'}>
        {applied.length ? 'Undo any of it, now or later. This list stays on the DJ Doc page.' : 'Your station is exactly as it was.'}
      </Head>
      {applied.length > 0 && (
        <ul className="m-0 list-none border border-ink bg-[var(--card-bg)] p-0">
          {applied.map(s => (
            <li key={s.id} data-item={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-soft-border py-2 pr-2 pl-4 last:border-0">
              <span className="min-w-0 flex-[1_1_220px]"><b className="text-[15px]">{s.title}</b><span className="block text-[13px] text-muted">{s.from} → {s.to}</span></span>
              <button type="button" aria-label={`Undo: ${s.title}`} onClick={() => onUndo(s.id)} className={cn(LINK, 'inline-flex items-center gap-1.5')}><Undo2 className="size-4" aria-hidden="true" />Undo</button>
            </li>
          ))}
        </ul>
      )}
      {applied.length > 1 && <button type="button" className={cn(LINK, 'mt-2')} onClick={() => onUndo(null)}>Undo everything</button>}

      {hands.length > 0 && <h3 className="mt-9 mb-3 font-display text-2xl font-bold">Now the bits that need you</h3>}
      <div className="grid gap-4">{hands.map(h => <Hand key={h.id} h={h} done={found.has(h.id)} onFound={() => onFound(h)} onSay={onSay} added={!!h.unlocks && applied.some(s => s.id === h.unlocks!.id)} onAdd={onAdd} clip={clip} onPick={onPick} />)}</div>

      <div className="mt-9 border-t border-ink pt-5">
        <p className="mt-0 mb-4 max-w-[62ch] text-[15px] text-muted">
          {skippedCount > 0 && `You skipped ${plural(skippedCount, 'suggestion')}. I won’t bring ${skippedCount === 1 ? 'it' : 'them'} up again unless you ask. `}
          Got a new machine, or just updated? Run it again and I’ll only mention what’s new.
        </p>
        <Big onClick={onAgain}><RotateCcw aria-hidden="true" />Run it again</Big>
      </div>
    </section>
  );
}

function Hand({ h, done, onFound, onSay, added, onAdd, clip, onPick }: { h: HandJob; done: boolean; onFound: () => void; onSay: (l: string) => void; added: boolean; onAdd: (s: Suggestion) => void; clip: Clip; onPick: (l: string | null) => void }) {
  const [tries, setTries] = useState(0);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [listening, setListening] = useState(false);
  const check = () => {
    setChecking(true);
    window.setTimeout(() => {
      setChecking(false);
      setTries(t => t + 1);
      if (tries > 0) onFound(); else onSay('Not there yet.');
    }, 900);
  };
  const copy = () => navigator.clipboard?.writeText(h.command!).then(() => setCopied(true), () => onSay('Couldn’t copy. Select it by hand.'));
  return (
    <article data-item={h.id} className={cn('border border-ink', done ? 'bg-[var(--card-bg)]' : 'border-dashed')}>
      <div className="p-4">
        <h4 className="m-0 flex items-center gap-2 font-display text-xl font-bold">{done && <Check className="size-5" aria-hidden="true" />}{h.title}</h4>
        {done ? <p className="mt-1 mb-0 text-[15px]">{h.found}</p> : (
          <>
            <p className="mt-1 mb-0 text-[15px]">{h.what} <span className="text-muted">{h.because}</span></p>
            <p className="mt-3 mb-0 text-[15px]">{h.steps}</p>
            {h.command && (
              <div className="mt-2 flex items-start gap-2 bg-ink p-3 text-bg">
                <pre className="m-0 min-w-0 flex-1 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">{h.command}</pre>
                <button type="button" onClick={copy} className="inline-flex min-h-9 flex-none cursor-pointer items-center gap-1.5 border border-bg bg-transparent px-2.5 text-[13px] font-bold text-bg focus-visible:outline-2 focus-visible:outline-[var(--accent)]"><Copy className="size-4" aria-hidden="true" />{copied ? 'Copied' : 'Copy'}</button>
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Big onClick={check} disabled={checking}>{checking ? 'Checking…' : tries ? 'Check again' : 'I’ve done it, check'}</Big>
              {tries > 0 && !checking && <span role="status" className="text-[14px] text-muted">{h.notYet}</span>}
            </div>
          </>
        )}
      </div>
      {done && h.unlocks && (
        <div className="border-t border-ink p-4">
          <p className="mt-0 mb-3 text-[15px]">{added ? <><b>{h.unlocks.title}</b> are on.</> : <>That unlocks <b>{h.unlocks.title.toLowerCase()}</b>. {h.unlocks.what}</>}</p>
          {!added && <div className="flex flex-wrap gap-3"><Big tone="accent" onClick={() => { clip.stop(); onAdd(h.unlocks!); }}>Switch them on</Big>{h.unlocks.hear && <Big onClick={() => { clip.stop(); setListening(!listening); }}>{listening ? 'Close' : 'Hear it first'}</Big>}</div>}
          {!added && listening && h.unlocks.hear && <div className="mt-4 border border-ink"><Listen pair={h.unlocks.hear} clip={clip} onChoose={(_, l) => onPick(l)} /></div>}
        </div>
      )}
    </article>
  );
}

/** Not part of the design: switches the sample machine and the layout. */
function PrototypeBar({ layout, machineId, onMachine, onRestart }: { layout: Layout; machineId: string; onMachine: (id: Machine['id']) => void; onRestart: () => void }) {
  const sel = 'min-h-11 max-w-full min-w-0 flex-1 cursor-pointer rounded-full border border-white/40 bg-[#26221e] px-3 text-[14px] text-white focus-visible:outline-2 focus-visible:outline-white';
  return (
    <div role="region" aria-label="Prototype controls" className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-2xl flex-wrap items-center gap-2 rounded-[28px] bg-[#161412] p-2 pl-4 text-[14px] text-white shadow-[0_6px_30px_rgba(0,0,0,.35)] ring-1 ring-white/20">
      <span className="w-full text-[13px] text-white/75 sm:w-auto">Prototype, sample data</span>
      <select id="machine" aria-label="Sample machine" value={machineId} onChange={e => onMachine(e.target.value as Machine['id'])} className={sel}>
        {MACHINES.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      <select id="layout" aria-label="Layout" value={layout} onChange={e => { location.hash = e.target.value; }} className={sel}>
        <option value="talk">A: Step by step</option>
        <option value="desk">B: One desk</option>
      </select>
      <button type="button" onClick={onRestart} aria-label="Start over" className="grid size-11 flex-none cursor-pointer place-items-center rounded-full border border-white/40 bg-transparent text-white focus-visible:outline-2 focus-visible:outline-white"><RotateCcw className="size-4" aria-hidden="true" /></button>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
