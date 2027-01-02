// PROTOTYPE. One clip at a time: real Piper, Kokoro and DJ recordings, a real
// talk bed, and the admin's own made-up songs for the transitions.
import { useCallback, useEffect, useRef, useState } from 'react';
import { playDeskDemo } from '../personas/desk-demo-audio';
import { playStemDemo } from '../stems/stem-demo-audio';
import { STEM_NAMES } from '../mixing-desk/stem-preview';
import type { ClipId } from './rules';

const FILES: Partial<Record<ClipId, string>> = {
  'talk-low': 'audio/talk-0-0-0.mp3', 'talk-mid': 'audio/talk-1-1-1.mp3', 'talk-high': 'audio/talk-2-2-2.mp3',
  'voice-piper': 'audio/voice-piper.mp3', 'voice-kokoro': 'audio/voice-kokoro.mp3', 'bed-off': 'audio/talk-2-2-2.mp3', 'bed-on': 'audio/talk-2-2-2.mp3',
};

function start(id: ClipId, done: (failed?: boolean) => void): () => void {
  if (id === 'mix-plain' || id === 'mix-dj') {
    const d = playDeskDemo(id === 'mix-dj' ? 'blend' : 'plain', done);
    if (!d) done(true);
    return () => d?.dispose();
  }
  if (id === 'mix-stems') {
    const d = playStemDemo('stem-blend', new Set(STEM_NAMES), done);
    if (!d) done(true);
    return () => d?.dispose();
  }
  const voice = new Audio(FILES[id]);
  let bed: HTMLAudioElement | null = null;
  let lead = 0;
  let out = 0;
  let dead = false;
  const stop = () => {
    dead = true;
    voice.pause();
    bed?.pause();
    window.clearTimeout(lead);
    window.clearInterval(out);
  };
  const fail = () => { if (!dead) { stop(); done(true); } };
  if (id === 'bed-on') {
    bed = new Audio('audio/bed.mp3');
    const b = bed;
    b.volume = 0.5;
    b.play().catch(fail);
    // The press has to start both, or a browser blocks the late one.
    voice.muted = true;
    voice.play().catch(fail);
    lead = window.setTimeout(() => { voice.currentTime = 0; voice.muted = false; b.volume = 0.2; }, 1200);
    voice.onended = () => {
      b.volume = 0.4;
      out = window.setInterval(() => {
        if (b.volume > 0.04) b.volume -= 0.04;
        else if (!dead) { stop(); done(); }
      }, 120);
    };
  } else {
    voice.onended = () => { if (!dead) done(); };
    voice.play().catch(fail);
  }
  return stop;
}

export function useClip() {
  const [playing, setPlaying] = useState<ClipId | null>(null);
  const [failed, setFailed] = useState(false);
  const stopper = useRef<(() => void) | null>(null);
  const stop = useCallback(() => { stopper.current?.(); stopper.current = null; setPlaying(null); }, []);
  useEffect(() => stop, [stop]);
  const toggle = useCallback((id: ClipId) => {
    const same = playing === id;
    stop();
    if (same) return;
    setFailed(false);
    setPlaying(id);
    stopper.current = start(id, bad => { stopper.current = null; setPlaying(null); if (bad) setFailed(true); });
  }, [playing, stop]);
  return { playing, failed, toggle, stop };
}
export type Clip = ReturnType<typeof useClip>;
