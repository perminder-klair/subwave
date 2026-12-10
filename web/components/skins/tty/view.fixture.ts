import { STILL_SIGNAL } from './term/signal';
import type { TtyModel } from './view';

/** A station mid-track, for the view's tests. */
export function fixtureModel(over: Partial<TtyModel> = {}): TtyModel {
  return {
    t: 10, calm: true, aspect: 0.46, banner: () => null,
    station: 'Sub/Wave', show: 'Night Shift', dj: 'Nova', context: 'clear 12° · 23:41',
    offline: false, tunedIn: true, playing: true, status: 'on air', boot: false, focus: false,
    track: {
      title: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine · 1998',
      facts: ['trip hop', '77 bpm'], moods: ['brooding'], elapsed: '2:13', duration: '5:29', ratio: 0.4,
    },
    booth: [
      { time: '23:38', text: 'picked Teardrop for the slow hour', kind: 'dj', speaker: 'Nova' },
      { time: '23:39', text: 'That was the long way round. Here is something slower.', kind: 'voice', speaker: 'Nova' },
    ],
    upNext: { title: 'Glory Box', artist: 'Portishead', requestedBy: 'sam' },
    history: [{ time: '23:34', title: 'Angel', artist: 'Massive Attack' }],
    logDeep: false, instrument: 'spectrum', signal: STILL_SIGNAL, coverShown: true, coverAvailable: true, rawCover: false,
    scene: { file: 'campfire.ans', hint: 'auto · night' },
    keys: {
      tuneLabel: 'tuned ●', tunePressed: true, tuneDisabled: false, tuneName: 'Stop listening', muted: false,
      like: { available: true, liked: false, count: 3, pending: false }, volume: 0.6, listeners: 4, signal: 'sig 42ms · good',
    },
    request: { open: false, prompt: 'listener@subwave:~$ req', ack: null, sending: false, closed: false },
    scroll: { booth: null, history: null },
    hover: null,
    ...over,
  };
}
