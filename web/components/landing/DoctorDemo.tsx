'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import DoctorRig from '../admin/DoctorRig';
import { doctorLine, onTheMeter, pokeLine, type DoctorTalk } from '../admin/doctor-lines';
import { doctorPageMood } from '../admin/doctor-mood';
import { EXPECTED_SECTIONS, fixFirstPart, rigStates, type RigPartId } from '../admin/doctor-rig';
import type { DoctorReport, DoctorSection } from '../admin/doctor-queries';
import LiveBuddy, { type PokePart } from '../booth-buddy/LiveBuddy';
import { SpeechBubble, usePassingLine } from '../booth-buddy/SpeechBubble';
import styles from './landing.module.css';

// DJ Doc on the landing page, running a sample check: the console's own rig,
// face and lines (components/admin), fed a made-up station whose library has no
// mood tags yet. Press Let's go and it goes round the parts, finds that and
// offers the same one-click fix the console does. Nothing is fetched and
// nothing is checked, which the caption says.

const SECTION_MS = 620;
const FIX_MS = 1700;
const LOOK_MS = 3000;

const section = (name: string, tagged: boolean): DoctorSection => ({
  name,
  findings: [
    name === 'Music library' && !tagged
      ? { label: 'mood-tag coverage', status: 'warn', fix: { id: 'tag-library', label: 'Tag library' } }
      : { label: name, status: 'ok' },
  ],
});

function sample(done: number, tagged: boolean): DoctorReport {
  const sections = EXPECTED_SECTIONS.slice(0, done).map(n => section(n, tagged));
  const warn = sections.filter(s => s.findings.some(f => f.status === 'warn')).length;
  return { t: '', sections, counts: { ok: sections.length - warn, warn, fail: 0, skip: 0 } };
}

type Step = 'idle' | 'running' | 'fixing' | 'done';

export default function DoctorDemo() {
  const [step, setStep] = useState<Step>('idle');
  const [done, setDone] = useState(0);
  const [tagged, setTagged] = useState(false);
  const [looking, setLooking] = useState(false);
  const [pointed, setPointed] = useState<RigPartId | null>(null);
  const [poked, say] = usePassingLine();
  const onPoke = useCallback((part: PokePart, streak: number) => say(pokeLine(part, streak)), [say]);

  const timers = useRef<number[]>([]);
  const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
  const clear = () => {
    timers.current.forEach(t => window.clearTimeout(t));
    timers.current = [];
  };
  useEffect(() => clear, []);

  const run = () => {
    clear();
    setStep('running');
    setDone(0);
    setLooking(false);
    EXPECTED_SECTIONS.forEach((_, i) => later(SECTION_MS * (i + 1), () => setDone(i + 1)));
    later(SECTION_MS * EXPECTED_SECTIONS.length + 60, () => {
      setStep('done');
      setLooking(true);
    });
    later(SECTION_MS * EXPECTED_SECTIONS.length + LOOK_MS, () => setLooking(false));
  };
  const start = () => {
    setTagged(false);
    run();
  };
  const fix = () => {
    clear();
    setStep('fixing');
    later(FIX_MS, () => {
      setTagged(true);
      run();
    });
  };

  const running = step === 'running';
  const report = step === 'idle' ? null : sample(done, tagged);
  const states = rigStates(report, running);
  const first = fixFirstPart(report, null, states);
  const talk: DoctorTalk = {
    running, reviewing: false, fixing: step === 'fixing', failed: false,
    report, review: null, states, first, pointed, sample: true,
  };
  const watching = onTheMeter(states) ?? pointed ?? (looking || step === 'fixing' ? first : null);
  const busy = running || step === 'fixing';

  return (
    <div className={styles.duo}>
      <div className={styles.duoWide}>
        <div className={styles.docStage}>
          <LiveBuddy
            mood={doctorPageMood(talk)}
            size={132}
            full
            playful
            restYaw={24}
            lookAt={watching ? `#doctor-demo [data-rig-part="${watching}"]` : null}
            onPoke={onPoke}
          />
          <SpeechBubble line={poked ?? doctorLine(talk)} />
        </div>
        <div className={styles.docActions}>
          {step === 'done' && first ? (
            <button type="button" className={styles.btn} onClick={fix}>Tag library</button>
          ) : (
            <button type="button" className={styles.btn} onClick={start} disabled={busy}>
              {running ? 'Running the levels…' : step === 'fixing' ? 'Fixing…' : step === 'done' ? 'Run it again' : 'Let’s go'}
            </button>
          )}
          <p className={styles.docNote}>A sample station. Yours gets the real check. Poke it, or drag to spin.</p>
        </div>
      </div>
      <div id="doctor-demo" className={styles.duoNarrow}>
        <DoctorRig report={report} review={null} running={running} onPoint={setPointed} jumps={false} />
      </div>
    </div>
  );
}
