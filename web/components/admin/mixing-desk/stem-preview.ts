// Display clocks follow the sample timeline stamped by the renderer. These are source-detail
// waveforms with predicted faders, not live output meters. Summing and limiting
// still happen in the renderer/mixer, not in this display.
export const STEM_NAMES = ['vocals', 'drums', 'bass', 'other'] as const;
export type StemName = typeof STEM_NAMES[number];
export type StemLanes = Record<StemName, { outgoing: number[]; incoming: number[] }>;
/** A Stem Blend that hands over between two lines, in clip seconds (stem-blend.ts `StemHandover`). */
export type StemHandover = {
  beats: number; lineEndsSec: number; voiceInSec: number; arrivesSec: number; outgoingRate: number;
  outgoingFrom: [number, number][]; incomingFrom: [number, number][];
};
export type StemBlendShape =
  | 'drums-late' | 'rhythm-late' | 'vocals-late'
  | 'loop-tighten' | 'drum-band-split' | 'filtered-exit' | 'held-vocal' | 'harmonic-sustain';
export type StemTransition = {
  regular?: { id: string; gainsDb: [number, number]; style: StemBlendShape; outgoingStartSec: number; incomingStartSec: number; stretch?: [number, number][]; vocalSwapSec?: number; bassSwapSec?: number; handover?: StemHandover };
  version?: 1 | 2; transitionId?: string;
  kind: 'stem-blend' | 'stem-beats'; durationSec: number; incomingAtSec: number;
  clipAiredAt?: string; incomingAiredAt?: string; markerOffsetSec?: number; forecastOffsetSec?: number; outgoingUntilSec: number; outgoingId?: string; incomingId?: string;
  mixStyle?: 'long-blend' | 'short-exchange' | 'bass-swap' | 'drums-first';
  brightness?: boolean;
  /** Stem Beats: the clip second one singer hands over to the other (a Stem Blend keeps its own under `regular`). */
  vocalSwapSec?: number;
  vocalSpacing?: { startSec: number; endSec: number };
  gainsDb?: [number, number]; outgoingGainDb?: number; incomingGainDb?: number;
  timing?: {
    sampleRate: number; outgoingStartSample: number; incomingEntryFrame: number; handoverFrame: number;
    outgoingEndFrame: number; clipFrames: number; incomingRate: number; releaseStartFrame: number;
    releaseEndFrame: number; tempoPeriodSeconds?: number;
    outgoingRamp?: { startFrame: number; endFrame: number; rate: number };
    loop?: { startSample: number; lengthSamples: number; repeats: number };
  };
  sources?: {
    outgoing?: { startSec: number; endSec: number | null; storageGain: number };
    incoming?: { startSec: number; endSec: number | null; storageGain: number };
  };
};

export const MIX_STYLE = {
  'long-blend': {label:'Long blend',description:'A longer musical overlap for compatible keys and spacious arrangements.'},
  'short-exchange': {label:'Short exchange',description:'Exchange bass and melody over four beats. A useful choice when keys may clash.'},
  'bass-swap': {label:'Bass swap',description:'Exchange bass over one beat while melodies blend longer. Try it with compatible keys.'},
  'drums-first': {label:'Drums first',description:'Build incoming drums gradually, then exchange bass and melody over four beats.'},
};

export const waveformKeys = {
  grid: (id: string) => ['now-playing', 'beat-grid', id] as const,
  events: (id: string | undefined, leadMs: number) => ['now-playing', 'visual-events', id, leadMs] as const,
  stems: (transition: StemTransition) => ['now-playing', 'stem-detail', transition.outgoingId, transition.incomingId,
    transition.kind, transition.regular, transition.timing, transition.sources, transition.durationSec] as const,
};

export function stemPairKey(transition: StemTransition): string {
  return `${transition.outgoingId}/${transition.incomingId}/${transition.regular?.id ?? transition.timing?.outgoingStartSample ?? transition.durationSec}`;
}

export function stemStyle(transition: StemTransition): string {
  if (transition.kind === 'stem-beats') {
    const style = transition.mixStyle && MIX_STYLE[transition.mixStyle].label;
    return style ? `Stem Beats · ${style}${transition.brightness ? ' + brightness' : ''}` : 'Stem Beats';
  }
  if (transition.regular?.handover) return `${transition.regular.handover.beats}-beat handover`;
  switch (transition.regular?.style) {
    case 'drums-late': return 'Drums late';
    case 'rhythm-late': return 'Rhythm late';
    case 'vocals-late': return 'Vocals late';
    case 'loop-tighten': return 'Loop tighten';
    case 'drum-band-split': return 'Drum band split';
    case 'filtered-exit': return 'Filtered exit';
    case 'held-vocal': return 'Held vocal';
    case 'harmonic-sustain': return 'Harmonic sustain';
    default: return 'Stem Blend';
  }
}

export function stemStages(transition: StemTransition) {
  const timing = transition.timing;
  const stages = [{at:0,label:'Outgoing lead'}, {at:transition.incomingAtSec,label:'Incoming opening enters'}];
  const handover = transition.regular?.handover;
  if (handover) {
    stages[1] = {at:handover.lineEndsSec,label:'Last line ends'};
    stages.push({at:handover.arrivesSec,label:'Next singer and bass'});
  } else if (transition.regular) {
    const delay = transition.regular.style === 'vocals-late' ? .75 : .5;
    const swap = transition.regular.vocalSwapSec;
    if (swap != null) stages.push({at:swap,label:'Singers swap'});
    if (transition.regular.bassSwapSec != null) stages.push({at:transition.regular.bassSwapSec,label:'Bass swaps'});
    if (swap == null || transition.regular.style !== 'vocals-late')
      stages.push({at:delay*transition.durationSec,label:['vocals-late','held-vocal'].includes(transition.regular.style)
        ? 'Incoming vocals enter' : transition.regular.style === 'rhythm-late' ? 'Incoming rhythm enters'
        : transition.regular.style === 'harmonic-sustain' ? 'Incoming rhythm enters' : 'Incoming drums enter'});
  } else if (timing) {
    const sr = timing.sampleRate;
    if (timing.loop) stages.push({at:transition.incomingAtSec + timing.loop.startSample / sr / timing.incomingRate,
      label:'Incoming drum loop'});
    stages.push({at:timing.handoverFrame / sr, label:transition.mixStyle === 'bass-swap' ? 'Bass handover'
      : ['drums-first','short-exchange'].includes(transition.mixStyle ?? '') ? 'Bass and melody handover' : 'Rhythm handover'});
    if (transition.vocalSwapSec != null) stages.push({at:transition.vocalSwapSec,label:'Singers swap'});
    stages.push({at:timing.outgoingEndFrame / sr,label:'Incoming track alone'});
    if (timing.incomingRate !== 1) stages.push({at:timing.releaseStartFrame / sr,label:'Returning to original tempo'},
      {at:timing.releaseEndFrame / sr,label:'Original tempo restored'});
  }
  stages.push({at:transition.durationSec,label:'Mix complete'});
  return stages.sort((a,b) => a.at-b.at);
}

/** Exchange points shown on the stem chart, using the same clock as the faders. */
export function stemHandoverMarkers(transition: StemTransition) {
  const timing = transition.timing;
  const markers: { at: number; label: string }[] = [];
  if (timing) {
    const arrival = timing.handoverFrame / timing.sampleRate;
    if (transition.mixStyle === 'bass-swap') markers.push({ at: arrival, label: 'Bass exchange' });
    else if (transition.mixStyle === 'short-exchange' || transition.mixStyle === 'drums-first')
      markers.push({ at: arrival, label: 'Bass and melody exchange' });
    else markers.push({ at: arrival, label: 'Rhythm handover' });
    if (transition.vocalSwapSec != null) markers.push({ at: transition.vocalSwapSec, label: 'Singers swap' });
  } else if (transition.regular?.handover) {
    const { lineEndsSec, arrivesSec } = transition.regular.handover;
    markers.push({ at: lineEndsSec, label: 'Last line ends' }, { at: arrivesSec, label: 'Next singer and bass' });
  } else if (transition.regular) {
    const style = transition.regular.style;
    const swap = transition.regular.vocalSwapSec;
    if (swap != null) markers.push({ at: swap, label: 'Singers swap' });
    if (transition.regular.bassSwapSec != null) markers.push({ at: transition.regular.bassSwapSec, label: 'Bass swaps' });
    const delay = style === 'vocals-late' || style === 'held-vocal' ? .75
      : style === 'rhythm-late' || style === 'harmonic-sustain' ? .5 : .5;
    if (swap == null || style !== 'vocals-late') markers.push({ at: transition.durationSec * delay,
      label: style === 'vocals-late' || style === 'held-vocal' ? 'Vocals enter' : style === 'rhythm-late' ? 'Rhythm enters' : 'Drums enter' });
  }
  if (transition.vocalSpacing) markers.push(
    { at: transition.vocalSpacing.startSec, label: 'Vocal space begins' },
    { at: transition.vocalSpacing.endSec, label: 'Vocal space ends' });
  return markers.filter(marker => marker.at > 0 && marker.at < transition.durationSec)
    .sort((a, b) => a.at - b.at);
}

/** Every named moment of the change once, in the order it happens. A stage at
 *  the same moment as an exchange is that exchange, under its shorter name. */
export function stemMoments(transition: StemTransition): { at: number; label: string; handover: boolean }[] {
  const handovers = stemHandoverMarkers(transition);
  return [
    ...stemStages(transition)
      .filter(stage => stage.label !== 'Outgoing lead' && !handovers.some(marker => Math.abs(marker.at - stage.at) < .01))
      .map(stage => ({ ...stage, handover: false })),
    ...handovers.map(marker => ({ ...marker, handover: true })),
  ].sort((a, b) => a.at - b.at);
}

/** Seconds between the beats of a mix whose songs were locked together. */
function beatPeriod(timing: NonNullable<StemTransition['timing']>, version: StemTransition['version']): number {
  // V1 has an eight-beat release; V2 uses sixteen beats. At native tempo,
  // a four-beat bar remains. Saved cues are 60–190 BPM, so its one-second minimum
  // never clips that native bar. This recovers the renderer's beat period
  // to sample-rounding precision without inventing a generic crossfade.
  const release = timing.releaseEndFrame-timing.releaseStartFrame;
  const releaseBeats = version === 2 ? 16 : 8;
  return timing.tempoPeriodSeconds
    ?? (release > 0 ? release/timing.sampleRate/releaseBeats : (timing.clipFrames-timing.releaseEndFrame)/timing.sampleRate/4);
}

/** The beat both songs share in a change, or null when they share none. */
export function stemBeatPeriod(transition: StemTransition): number | null {
  const period = transition.kind === 'stem-beats' && transition.timing ? beatPeriod(transition.timing,transition.version) : 0;
  return period > 0 ? period : null;
}

/** The faders of a handover, as stem_handover.py `render` sets them. */
function handoverVolumes(handover: StemHandover, stem: StemName, seconds: number, clamp: (value: number) => number) {
  const { lineEndsSec, voiceInSec, arrivesSec } = handover;
  const along = clamp((seconds-lineEndsSec)/(arrivesSec-lineEndsSec));
  if (stem === 'vocals') return { outgoing: clamp((lineEndsSec+.3-seconds)/.3), incoming: clamp((seconds-voiceInSec)/.05) };
  if (stem === 'bass') {
    const turn = clamp((seconds-arrivesSec+.01)/.14+1)*Math.PI/2;
    return { outgoing: Math.cos(turn)*clamp(1.15-.45*along), incoming: Math.sin(turn) };
  }
  return { outgoing: Math.cos(clamp((along-.35)/.65)*Math.PI/2), incoming: Math.sin(along*Math.PI/2) };
}

/** The shape's own envelopes, as shares of the clip: the incoming stem starts
 *  at `delay`, the outgoing finishes at `outEnd` (the spec's bar positions). */
function shapeEnvelope(style: StemBlendShape, stem: StemName): { delay: number; outEnd: number } {
  switch (style) {
    case 'rhythm-late': return { delay: stem === 'drums' || stem === 'bass' ? .5 : 0, outEnd: 1 };
    case 'vocals-late': return { delay: stem === 'vocals' ? .75 : 0, outEnd: 1 };
    case 'held-vocal': return {
      delay: .75,
      outEnd: stem === 'vocals' ? .75 : .5,
    };
    case 'harmonic-sustain': return {
      delay: stem === 'drums' || stem === 'bass' ? .25 : stem === 'other' || stem === 'vocals' ? .5 : 0,
      outEnd: stem === 'other' ? 1 : .5,
    };
    case 'drum-band-split': return { delay: stem === 'drums' ? .5 : 0, outEnd: 1 };
    case 'drums-late': return { delay: stem === 'drums' ? .5 : 0, outEnd: 1 };
    default: return { delay: 0, outEnd: 1 };
  }
}

/** Predict the renderer's stem faders, then apply the saved station gains. */
export function stemVolumes(transition: StemTransition, stem: StemName, seconds: number) {
  const clamp = (value: number) => Math.max(0,Math.min(1,value));
  let outgoing = 0, incoming = 0;
  if (seconds >= 0 && seconds < transition.durationSec) {
    const timing = transition.timing;
    if (transition.regular?.handover) {
      ({ outgoing, incoming } = handoverVolumes(transition.regular.handover, stem, seconds, clamp));
    } else if (transition.regular) {
      const position = clamp(seconds/transition.durationSec);
      const style = transition.regular.style;
      const swap = stem === 'vocals' ? transition.regular.vocalSwapSec : undefined;
      const { delay, outEnd } = shapeEnvelope(style, stem);
      const edge = Math.min(1,seconds/.01,(transition.durationSec-seconds)/.01);
      outgoing = Math.cos(clamp(position / outEnd) * Math.PI / 2) * edge;
      incoming = Math.sin(clamp((position-delay)/(1-delay))*Math.PI/2)*edge;
      // One singer at a time, each at full level, on the renderer's own two fades (stem_beats_audition.py).
      if (swap != null) { outgoing = clamp((swap-seconds)/.3)*edge; incoming = clamp((seconds-swap)/.1)*edge; }
      // One bassline at a time: both move over 140 ms and are done 10 ms before the bar line.
      const bassSwap = stem === 'bass' ? transition.regular.bassSwapSec : undefined;
      if (bassSwap != null) {
        const turn = clamp((seconds-bassSwap+.01)/.14+1)*Math.PI/2;
        outgoing = Math.cos(turn)*edge; incoming = Math.sin(turn)*edge;
      }
    } else if (timing) {
      const sr = timing.sampleRate;
      const arrival = timing.handoverFrame/sr;
      const period = beatPeriod(timing,transition.version);
      const drumRamp = transition.mixStyle === 'drums-first' ? 32 : 4;
      let rhythmStart = Math.max(transition.incomingAtSec,arrival-drumRamp*period);
      if (timing.loop) rhythmStart = Math.min(rhythmStart,
        transition.incomingAtSec+timing.loop.startSample/sr/timing.incomingRate);
      const rhythm = clamp((seconds-rhythmStart)/Math.max(1/sr,arrival-rhythmStart));
      const exchangeHalf = (transition.mixStyle === 'bass-swap' ? .5 : 2)*period;
      const exchange = clamp((seconds-arrival+exchangeHalf)/Math.max(1/sr,exchangeHalf*2));
      outgoing = seconds < transition.outgoingUntilSec ? 1 : 0;
      if (stem === 'vocals' || stem === 'other') outgoing *= clamp((transition.outgoingUntilSec-seconds)/.03);
      incoming = seconds < transition.incomingAtSec ? 0 : stem === 'drums' || stem === 'bass' ? rhythm : 1;
      if ((['short-exchange','drums-first'].includes(transition.mixStyle ?? '') && (stem === 'bass' || stem === 'other'))
        || (transition.mixStyle === 'bass-swap' && stem === 'bass')) {
        outgoing *= 1-exchange;
        incoming = seconds < transition.incomingAtSec ? 0 : exchange;
      }
      if (stem === 'vocals' && transition.vocalSwapSec != null) {
        outgoing *= clamp((transition.vocalSwapSec-seconds)/.3); incoming *= clamp((seconds-transition.vocalSwapSec)/.1);
      }
    } else {
      // Regular Stem Blend carries outgoing DRUMS under incoming bass/melody/
      // vocals, then drops in incoming drums. Its internal bar timing is not
      // published, so retain an explicitly estimated drum handover only.
      const drop = transition.incomingAtSec;
      outgoing = stem === 'drums' ? clamp((drop-seconds)/Math.max(.03,drop/4)) : 0;
      incoming = stem === 'drums' ? Number(seconds >= drop) : 1;
      outgoing *= 10 ** (-3/20); // borrowed groove sits below the incoming track
    }
  }
  const spacing = transition.vocalSpacing;
  if (spacing && stem === 'vocals' && seconds >= spacing.startSec && seconds < spacing.endSec) {
    const phase = clamp(Math.min(seconds - spacing.startSec, spacing.endSec - seconds) / .4);
    outgoing *= .5 + .5 * Math.cos(Math.PI * phase);
  }
  const gainsDb = transition.gainsDb;
  return {
    outgoing:outgoing*10**((gainsDb?.[0] ?? transition.outgoingGainDb ?? 0)/20),
    incoming:incoming*10**((gainsDb?.[1] ?? transition.incomingGainDb ?? 0)/20),
  };
}

/** Keep an active mix through its native-tempo return, then expire its history. */
export function stemDetailVisible(transition: StemTransition, currentId: string | undefined,
  history: readonly {id: string; startedAt: number; playedSeconds?: number; duration: number}[],
  nowMs: number, historySeconds: number, window?: {startAt: number; endAt: number} | null): boolean {
  if (transition.outgoingId === currentId) return true;
  if (transition.incomingId !== currentId) return false;
  if (window && nowMs >= window.startAt && nowMs < window.endAt) return true;
  return history.some(track => track.id === transition.outgoingId
    && track.startedAt + (track.playedSeconds ?? track.duration) * 1000 > nowMs - historySeconds * 1000);
}

/** Where in the outgoing window a tempo-matched clip is reading: straight lines
 *  between the renderer's own (source, clip) points, in seconds. */
function unstretched(stretch: [number, number][] | undefined, seconds: number): number {
  let from: [number, number] = [0, 0];
  for (const to of stretch ?? []) {
    if (seconds < to[1]) return from[0]+(seconds-from[1])*(to[0]-from[0])/(to[1]-from[1]);
    from = to;
  }
  return from[0]+seconds-from[1];
}

/** Where a handover reads one side's music: each stretch from where the
 *  renderer took it, some of it more than once. The next singer is never
 *  borrowed, so that lane counts back from the bar line they arrive on. */
function handoverSource(handover: StemHandover, side: 'outgoing' | 'incoming', seconds: number, stem: StemName): number | null {
  const pieces = side === 'outgoing' ? handover.outgoingFrom : handover.incomingFrom;
  const piece = side === 'incoming' && stem === 'vocals' ? pieces.at(-1) : pieces.filter(([at]) => at <= seconds).at(-1);
  if (!piece) return null;
  const source = piece[1]+(seconds-piece[0])*(side === 'outgoing' ? handover.outgoingRate : 1);
  return source >= 0 ? source : null;
}

/** Source sample corresponding to a position in the rendered clip, loops included. */
export function stemSourceSeconds(transition: StemTransition, side: 'outgoing' | 'incoming', seconds: number, stem: StemName = 'drums'): number | null {
  if (seconds < 0 || seconds >= transition.durationSec) return null;
  if (side === 'outgoing' && seconds >= transition.outgoingUntilSec) return null;
  if (side === 'incoming' && transition.timing && seconds < transition.incomingAtSec) return null;
  const timing = transition.timing;
  const region = transition.sources?.[side];
  if (transition.regular?.handover) return handoverSource(transition.regular.handover, side, seconds, stem);
  if (transition.regular) {
    if (side === 'incoming') return transition.regular.incomingStartSec+seconds;
    return transition.regular.outgoingStartSec+unstretched(transition.regular.stretch, seconds);
  }
  if (!timing) {
    const start = side === 'outgoing' ? (region?.endSec ?? transition.durationSec) - transition.durationSec : 0;
    return start + seconds;
  }
  if (side === 'outgoing') {
    const ramp = timing.outgoingRamp;
    if (!ramp) return timing.outgoingStartSample / timing.sampleRate + seconds;
    const frame = seconds * timing.sampleRate;
    const span = ramp.endFrame - ramp.startFrame;
    const progress = Math.max(0, Math.min(span, frame - ramp.startFrame));
    const shift = (ramp.rate - 1) * (progress * progress / (2 * span) + Math.max(0, frame - ramp.endFrame));
    return (timing.outgoingStartSample + frame + shift) / timing.sampleRate;
  }
  const frame = (seconds - transition.incomingAtSec) * timing.sampleRate;
  const start = timing.releaseStartFrame - timing.incomingEntryFrame;
  const finish = timing.releaseEndFrame - timing.incomingEntryFrame;
  const ramp = Math.max(0, Math.min(finish-start, frame-start));
  let source = timing.incomingRate * Math.min(frame,start) + timing.incomingRate * ramp
    + (finish > start ? (1-timing.incomingRate) * ramp*ramp / (2*(finish-start)) : 0) + Math.max(0,frame-finish);
  if (timing.loop) {
    const end = timing.loop.startSample+timing.loop.lengthSamples;
    const inserted = timing.loop.lengthSamples*timing.loop.repeats;
    if (source >= end+inserted) source -= inserted;
    else if (source >= end) {
      if (stem !== 'drums') return null;
      source = timing.loop.startSample+(source-end)%timing.loop.lengthSamples;
    }
  }
  return source/timing.sampleRate;
}

export function stemPeaks(buffer: Pick<AudioBuffer,'numberOfChannels'|'getChannelData'|'sampleRate'|'length'>,
  transition: StemTransition, side: 'outgoing' | 'incoming', bins = 240, stem: StemName = 'drums'): number[] {
  const channels = Array.from({length:buffer.numberOfChannels}, (_,i) => buffer.getChannelData(i));
  const region = transition.sources?.[side];
  return Array.from({length:bins}, (_,bin) => {
    let peak = 0;
    // Bound drawing work and sample through loop edges instead of stretching
    // the entire cached region to fit the clip. No audio is retained in cache.
    for (let sample=0;sample<128;sample++) {
      const source = stemSourceSeconds(transition,side,(bin+(sample+.5)/128)/bins*transition.durationSec,stem);
      if (source == null) continue;
      const index = Math.floor((source-(region?.startSec ?? 0))*buffer.sampleRate);
      if (index < 0 || index >= buffer.length) continue;
      for (const channel of channels) peak = Math.max(peak,Math.abs(channel[index] ?? 0)/(region?.storageGain ?? 1));
    }
    return peak;
  });
}

/** Sample cached 100 ms source envelopes without transferring or decoding FLAC in the browser. */
export function stemEnvelopePeaks(envelope: { peaks: number[]; startSec: number; storageGain: number },
  transition: StemTransition, side: 'outgoing' | 'incoming', bins = 240, stem: StemName = 'drums'): number[] {
  return Array.from({length:bins}, (_,bin) => {
    let peak = 0;
    for (let sample=0;sample<128;sample++) {
      const source = stemSourceSeconds(transition,side,(bin+(sample+.5)/128)/bins*transition.durationSec,stem);
      if (source == null) continue;
      const index = Math.floor((source-envelope.startSec)*10);
      if (index >= 0 && index < envelope.peaks.length) peak = Math.max(peak,envelope.peaks[index] ?? 0);
    }
    return peak/Math.max(0.000001,envelope.storageGain);
  });
}
