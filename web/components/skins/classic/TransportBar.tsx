'use client';

import { memo, useEffect, useRef, type RefObject } from 'react';
import { animate as motionAnimate, m, useAnimate } from 'motion/react';
import { ChevronDown, ChevronUp, Volume2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useIsIOS } from '@/lib/hooks';
import { SCALE_MAX, type SignalQuality } from '@/hooks/useSignal';
import type { PlayerStatus } from '@/hooks/usePlayer';
import { UNDERGLOW_H, UNDERGLOW_W } from './Waveform';
import { useVolumeDial } from '../useDial';

export interface TransportBarProps {
  tunedIn: boolean;
  status?: PlayerStatus;
  onTune: () => void;
  offline?: boolean;
  volume: number;
  setVolume: (v: number) => void;
  /** Increments on keyboard-only volume adjusts; knob drags don't tick it. */
  volumePulse?: number;
  muted: boolean;
  onToggleMute: () => void;
  /** Measured round-trip latency in ms (null before the first probe lands). */
  latencyMs: number | null;
  signalQuality: SignalQuality;
  /** Current station listener count — shown as text in the signal readout. */
  listeners: number | null;
  /** The waveform paints its bars here too, as the deck's glow. */
  underglowRef?: RefObject<HTMLCanvasElement | null>;
}

const SCALE_NUMS = [0, 50, 100, 150, 200, 250];

const QUALITY_LABEL: Record<SignalQuality, string> = {
  offline: 'Offline',
  idle: 'Standby',
  acquiring: 'Acquiring',
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
};

// Honour reduced-motion for the imperative motion pulses (the CSS transitions
// are already gated in globals.css). Read at call time so a setting change
// mid-session is respected.
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default memo(function TransportBar({
  tunedIn,
  status = 'idle',
  onTune,
  offline = false,
  volume,
  setVolume,
  volumePulse,
  muted,
  onToggleMute,
  latencyMs,
  signalQuality,
  listeners,
  underglowRef,
}: TransportBarProps) {
  // iOS Safari makes HTMLMediaElement.volume read-only and ignores a Web Audio
  // GainNode inside an installed PWA, so the on-screen knob can't actually
  // attenuate there. Swap it for a hardware-volume hint instead of shipping a
  // dead control (issue #298).
  const iosVolumeLocked = useIsIOS();

  // Surfaced on the power ring so the player doesn't claim to play while
  // still silent.
  const connecting = status === 'connecting';

  // -135° (silent) → +135° (full), matching the conic scale's `from -135deg`
  // origin in globals.css.
  const angle = -135 + volume * 270;

  // Parked at 0% before the first probe, pegged to the top when one failed.
  const needlePct =
    latencyMs != null
      ? Math.min(100, (Math.min(latencyMs, SCALE_MAX) / SCALE_MAX) * 100)
      : signalQuality === 'poor'
        ? 100
        : 0;
  const qualityLabel = QUALITY_LABEL[signalQuality];
  const latencyText = latencyMs != null ? `${latencyMs} ms` : '—';
  const qualityTone =
    signalQuality === 'idle' || signalQuality === 'offline' ? 'text-muted' : 'text-vermilion';

  // Fires on the tunedIn flip, not the click, so keyboard and media keys get
  // the same feedback.
  const [tuneScope, animateTune] = useAnimate<HTMLButtonElement>();
  const prevTunedInRef = useRef(tunedIn);
  useEffect(() => {
    if (prevTunedInRef.current === tunedIn) return;
    prevTunedInRef.current = tunedIn;
    if (!tuneScope.current || prefersReducedMotion()) return;
    animateTune(tuneScope.current, { scale: [1, 1.06, 1] }, { duration: 0.25, ease: [0.2, 0.7, 0.2, 1] });
  }, [tunedIn, animateTune, tuneScope]);

  const dial = useVolumeDial<HTMLDivElement>(volume, setVolume);
  const knobRef = dial.node;

  // Scale the WRAPPER: the inner .fz-knob owns the rotate transform and
  // scaling it would clobber that. Skips the initial mount tick.
  const firstPulseRef = useRef(true);
  useEffect(() => {
    if (firstPulseRef.current) {
      firstPulseRef.current = false;
      return;
    }
    if (volumePulse == null) return;
    const el = knobRef.current;
    if (el && !prefersReducedMotion()) {
      motionAnimate(el, { scale: [1, 1.12, 1] }, { duration: 0.12, ease: [0.2, 0.7, 0.2, 1] });
    }
  }, [volumePulse, knobRef]);

  // Throttled haptic tick on any volume change (drag or keyboard).
  const prevVolumeRef = useRef(volume);
  const lastVibrateRef = useRef(0);
  useEffect(() => {
    if (prevVolumeRef.current === volume) return;
    prevVolumeRef.current = volume;
    const now = Date.now();
    if (now - lastVibrateRef.current > 70 && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(4);
      lastVibrateRef.current = now;
    }
  }, [volume]);

  const handleTune = () => {
    if (offline) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(8);
    }
    onTune();
  };

  const handleMute = () => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(6);
    }
    onToggleMute();
  };

  return (
    <div
      // Safe-area insets live on the deck below, not here, so its background
      // fills to the screen edge with no page bg peeking through.
      className="absolute inset-x-0 bottom-0 z-20"
    >
      <div className="fz-deck relative grid grid-cols-[auto_1fr_auto] items-stretch bg-[var(--fz-panel)] pt-3 pr-[env(safe-area-inset-right)] pb-[calc(env(safe-area-inset-bottom)_+_0.75rem)] pl-[env(safe-area-inset-left)] shadow-[var(--glass-rim)] [border-top:1px_solid_var(--fz-edge)]">
        {/* The waveform's light, carried on down. Its sides are the band's, so
            the played part ends under itself; the canvas is one of its own 40
            columns wider at each end (see UNDERGLOW_W). One strength in light
            and dark, unlike the band: the labels sit on this one. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-4 left-4 opacity-[0.07] sm:right-32 sm:left-8">
          <canvas ref={underglowRef} width={UNDERGLOW_W} height={UNDERGLOW_H} className="absolute inset-y-0 -left-[2.5%] h-full w-[105%]" />
        </div>
        <div className="relative flex flex-col items-center justify-center gap-1.5 px-4 pt-1 pb-2 md:px-5 md:pt-1 md:pb-2.5 lg:gap-2 lg:px-6 lg:pt-1.5 lg:pb-3">
          <span className="v3-caption hidden text-muted lg:block">Power</span>
          <m.button
            ref={tuneScope}
            onClick={offline ? undefined : handleTune}
            disabled={offline}
            aria-disabled={offline}
            aria-pressed={tunedIn}
            aria-label={offline ? 'Stream offline' : tunedIn ? 'Tune out' : 'Tune in'}
            title={offline ? 'The station is currently off air' : tunedIn ? 'Tune out' : 'Tune in'}
            data-tuned={tunedIn ? 'true' : 'false'}
            whileTap={offline ? undefined : { scale: 0.95 }}
            transition={{ duration: 0.09, ease: [0.2, 0.7, 0.2, 1] }}
            className="fz-power v3-focus h-10 w-10 md:h-11 md:w-11 lg:h-[50px] lg:w-[50px]"
          >
            <span className={cn('fz-ring', connecting && 'v3-connecting-pulse')} />
          </m.button>
        </div>

        {/* From lg the side columns stack a caption over a 50px control, so this
            column mirrors that stack — same padding, a 15px label line, the same
            gap, a 50px scale row — to put its label on the captions' line and the
            scale on the knobs' centre. Below lg there are no captions and the
            label + scale block simply centres against the knobs. */}
        <div className="relative flex min-w-0 items-center justify-center px-2 [border-left:1px_solid_var(--fz-line)] md:px-5 lg:px-6 lg:pt-1.5 lg:pb-3">
          <div className="flex w-full flex-col justify-center gap-1 font-mono lg:gap-2">
            <div className="flex items-baseline justify-between gap-2 lg:gap-4 lg:leading-[15px]">
              <span className="text-[11px] font-semibold tracking-[0.04em] whitespace-nowrap text-ink lg:text-[12px]">
                Signal · <b className={cn('font-bold', qualityTone)}>{qualityLabel}</b>
              </span>
              <span
                className="v3-tab-num text-[11px] tracking-[0.06em] whitespace-nowrap text-muted lg:text-[12px] lg:tracking-[0.08em]"
                title={listeners != null ? `${listeners} listening · ${latencyText}` : latencyText}
                aria-label={listeners != null ? `${listeners} listening, ${latencyText}` : latencyText}
              >
                {listeners != null ? `${listeners} ♪ · ${latencyText}` : latencyText}
              </span>
            </div>
            <div className="fz-scale h-8 lg:my-1 lg:h-[42px]" aria-hidden="true">
              <div className="fz-ticks" />
              <div
                className="fz-needle"
                ref={(el) => { if (el) el.style.setProperty('--fz-needle-pos', `${needlePct}%`); }}
              >
                <div className="fz-grip" />
              </div>
              <div className="fz-nums">
                {SCALE_NUMS.map((n) => (
                  <span key={n}>{n}</span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="relative flex flex-col items-center justify-center gap-1.5 px-4 pt-1 pb-2 [border-left:1px_solid_var(--fz-line)] md:px-5 md:pt-1 md:pb-2.5 lg:gap-2 lg:px-6 lg:pt-1.5 lg:pb-3">
          <span className={cn('v3-caption hidden lg:block', dial.turning ? 'v3-tab-num text-ink' : 'text-muted')}>
            {dial.turning ? `${Math.round(volume * 100)}%` : 'Volume'}
          </span>
          {iosVolumeLocked ? (
            // iOS: volume is hardware-only (see iosVolumeLocked above), so
            // echo a volume rocker rather than ship a dead knob.
            <div
              className="flex h-10 items-center gap-1.5 text-muted lg:h-[50px]"
              title="On iOS, volume is set with your device's buttons"
              aria-label="Volume is controlled by your device's hardware buttons"
            >
              <Volume2 size={20} strokeWidth={1.5} aria-hidden="true" />
              <span className="-my-0.5 flex flex-col leading-none" aria-hidden="true">
                <ChevronUp size={12} strokeWidth={2.25} />
                <ChevronDown size={12} strokeWidth={2.25} />
              </span>
            </div>
          ) : (
            // 50px from lg like the power key, so both captions start on one line.
            <div className="flex items-center gap-3 lg:h-[50px] lg:gap-4">
              <div
                {...dial.props}
                title="Volume: drag, scroll or use the arrow keys"
                // The hit area reaches past the drawn knob to a full fingertip.
                className="fz-knob-wrap v3-focus h-10 w-10 cursor-grab touch-none rounded-full select-none before:absolute before:-inset-x-1.5 before:-inset-y-2.5 before:content-[''] active:cursor-grabbing lg:h-[48px] lg:w-[48px]"
              >
                {/* Below lg there's no caption to read the level from, and a finger covers the
                    pointer it is turning, so it shows above the knob. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'v3-tab-num pointer-events-none absolute bottom-full left-1/2 z-10 mb-4 -translate-x-1/2 border border-ink bg-bg px-2 py-0.5 font-mono text-[12px] font-bold text-ink transition-opacity duration-150 lg:hidden',
                    dial.turning ? 'opacity-100' : 'opacity-0',
                  )}
                >
                  {Math.round(volume * 100)}%
                </span>
                <div className="fz-knob-ticks" />
                <div
                  className="fz-knob"
                  ref={(el) => { if (el) el.style.setProperty('--fz-angle', `${angle}deg`); }}
                >
                  <span className="fz-cap" />
                  <span className="fz-pointer" />
                </div>
              </div>

              <button
                type="button"
                onClick={handleMute}
                aria-pressed={muted}
                aria-label={muted ? 'Unmute' : 'Mute'}
                title={muted ? 'Unmute' : 'Mute'}
                data-muted={muted ? 'true' : 'false'}
                className="fz-grille v3-focus relative h-9 w-9 touch-manipulation before:absolute before:-inset-x-1 before:-inset-y-2.5 before:content-[''] lg:h-10 lg:w-10"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
