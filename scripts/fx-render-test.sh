#!/usr/bin/env bash
# Transition-FX render harness: offline validation of the DJ sweep/washout
# against the real Liquidsoap image. `liquidsoap --check` does not catch runtime
# behaviour (native `echo` type-checks but is a no-op in this build), so the
# renders are the evidence and the WAVs are the deliverable.
#
# Usage:
#   scripts/fx-render-test.sh probe
#       Phase 0 — can filter.rc + comb be instantiated inside a cross transition
#       callback on a request.queue-backed source? Renders dry vs fx and compares
#       md5 so a silent no-op can't pass. Decides per-branch (A) vs global-bus (B).
#   scripts/fx-render-test.sh render <a-audio> <b-audio> [dry|sweep|washout|both|blend|dissolve|chop|loop]
#       Phase 1 — render the a→b transition with the production envelope logic
#       (mirrored from radio.liq) and print an RMS-over-time table. Default
#       renders every variant. EP=false renders the blend and the loop with
#       the equal-power switch off.
#   scripts/fx-render-test.sh xchain
#       Regression checks for distinct tracks, repeated files/jingles and
#       metadata replay; every transition must buffer its outgoing stamp.
#   scripts/fx-render-test.sh loopcheck
#       Regression check — fail if Loop's capture-pass level differs from the
#       plain transition by more than 1 dB on deterministic pink noise.
#   scripts/fx-render-test.sh loopgaps
#       Regression check — fail if Loop drops out at a repeat: any 5 ms window
#       more than 6 dB under its neighbours on a steady 1 kHz tone, for an
#       on-grid and an off-grid bar (a comb never keeps its first frame).
#   scripts/fx-render-test.sh jingleseam
#       Regression check — on A -> jingle -> B, B's entry gesture must stand
#       down on the jingle's seam yet still arm on a direct A -> B seam. Lifts
#       the arming lines, the jingle mark and the cross stamps from radio.liq.
#   scripts/fx-render-test.sh eqpower
#       Regression check — the plain crossfade's equal-power curve (J4) holds the
#       level mid-cross where linear dips ~3 dB, and only song-to-song seams take
#       it. Lifts equal_power_fade and the equal_power_seam rule from radio.liq.
#   scripts/fx-render-test.sh ampgain
#       Regression check — a transition gain must ignore the incoming track's
#       liq_amplify (every amplify in dj_transition passes override=null). Lifts
#       the sweep's incoming side and renders it with an annotated incoming.
#   scripts/fx-render-test.sh jingledry
#       Regression check — a stinger shorter than the crossfade must air dry at
#       full level, not as its own fade-in under the outgoing track. Lifts the
#       seam block and the jingle mark from radio.liq.
#   scripts/fx-render-test.sh sweepstep
#       Regression check — the sweep must not step the level when it engages,
#       must hold the blend within 1 dB of the linear plain crossfade, and must
#       still choke the outgoing's highs. Lifts both sweep blocks from radio.liq.
#       A sweep seam never takes the equal-power curve, so the reference is the
#       linear fade.
#   scripts/fx-render-test.sh duckdepth
#       Regression check — the voice duck must still duck: a steady tone under a
#       voice clip dips to the configured depth (20*log10(duck_voice), -13.2 dB
#       at 0.22) while the clip plays and recovers after it. Lifts the
#       duck_voice default, smooth_add_track and the voice layer's call from
#       radio.liq, so a rewrite that type-checks but airs no duck fails here.
#   scripts/fx-render-test.sh sfxlevel
#       Regression check — a sound effect must air at its own level: a stinger
#       over a steady tone reads within 1.5 dB of its file while the tone sits
#       at the layer's p under it and recovers after. Lifts smooth_add_track
#       and the sound-effects layer from radio.liq (the layer aired every
#       stinger at 1 - p, 10.5 dB down, until its pre-gain made that up).
#   scripts/fx-render-test.sh gestures
#       Regression check — renders radio.liq's own dj_transition (lifted whole,
#       not mirrored) for every gesture on uncorrelated pink noise and fails one
#       whose mix leaves its level band across the seam: the washout must not
#       sink into a hole (it once fell to -11.8 dB), the blend and the loop
#       must hold the equal-power level and fall back to linear with the switch
#       off. Also sends one burst through the washout and counts its tail:
#       fifteen falling repeats, then silence, and bounds its worst case, a
#       tone that repeats exactly at the tap (+5.0 dB, allowed +6).
#   scripts/fx-render-test.sh orphans
#       Regression check — jingle seams must not leave never-started clocks
#       behind (a_source/b_source built but unused on a jingle seam leaked ~3
#       clocks per jingle on air). Lifts the a_source / b_source / seam blocks
#       from radio.liq, plays tracks and jingles for ORPHANS_SECS (default 60 s,
#       capped at 0.5 CPU) and counts `ticks: 0` clocks over the telnet.
#
# Output lands in .fx-render/ next to this script (gitignored).

set -euo pipefail

IMAGE="${LIQ_IMAGE:-savonet/liquidsoap:v2.4.6}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$HERE/.fx-render"
mkdir -p "$WORK"

liq() { # liq <script.liq> [env FX=...]
  local script="$1"; shift
  docker run --rm --user "$(id -u):$(id -g)" -v "$WORK":/work "$@" \
    "$IMAGE" "/work/$script" 2>&1
}

gen_tones() {
  # Deterministic inputs: A = 440 Hz sine, B = 880 Hz sine, 12 s each, -12 dB.
  [ -f "$WORK/a.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=440:duration=12" -af volume=-12dB -ar 44100 -ac 2 "$WORK/a.wav"
  [ -f "$WORK/b.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=880:duration=12" -af volume=-12dB -ar 44100 -ac 2 "$WORK/b.wav"
}

probe() {
  gen_tones
  cat > "$WORK/probe.liq" <<'LIQ'
# Phase-0 probe: instantiate filter.rc (x2) + comb on the outgoing branch inside
# a cross transition callback over a request.queue-backed source, the exact
# topology radio.liq's per-branch effects need. FX=on closes the filter and
# raises comb feedback statically so a dry-vs-fx md5 compare proves the operators
# touch the audio at all.
settings.log.stdout := true
settings.log.level := 3

fx_on = environment.get("FX") == "on"
fx_cut = ref(9000.)
fx_fb  = ref(-90.)
if fx_on then
  fx_cut := 500.
  fx_fb  := -3.
end

q = request.queue(id="q")
q.push(request.create("/work/a.wav"))
q.push(request.create("/work/b.wav"))

def t(a, b) =
  log("PROBE: transition fired")
  d = 4.
  a_src = fade.out(duration=d, a.source)
  a_src = filter.rc(frequency={fx_cut()}, mode="low", wetness=1.,
            filter.rc(frequency={fx_cut()}, mode="low", wetness=1., a_src))
  a_src = comb(delay=0.3, feedback={fx_fb()}, a_src)
  # INCOMING branch too: the bass-swap HPF + surfacing LPF live on b — prove
  # the same operator class instantiates on the incoming side of the callback.
  b_src = fade.in(duration=d, b.source)
  b_src = filter.rc(frequency={fx_cut()}, mode="high", wetness=1.,
            filter.rc(frequency={fx_cut()}, mode="low", wetness=1., b_src))
  add(normalize=false, [a_src, b_src])
end

music = cross(duration=4., t, q)
out = environment.get("OUT")
output.file(%wav, fallible=true, "/work/#{out}", music)
clock.assign_new(sync="none", [music])
thread.run(delay=25., fun() -> shutdown())
LIQ

  echo "== probe: dry render =="
  local log_dry log_fx
  log_dry=$(liq probe.liq -e FX=off -e OUT=probe-dry.wav) || { echo "$log_dry"; echo "PROBE FAILED (dry run crashed)"; return 1; }
  echo "== probe: fx render =="
  log_fx=$(liq probe.liq -e FX=on -e OUT=probe-fx.wav) || { echo "$log_fx"; echo "PROBE FAILED (fx run crashed)"; return 1; }

  local verdict=0
  for l in "$log_dry" "$log_fx"; do
    if grep -qi "early computation" <<<"$l"; then
      echo "VERDICT: FAIL — 'Early computation of source content-type' fired. Use Approach B (global-bus)."
      verdict=1
    fi
    if ! grep -q "PROBE: transition fired" <<<"$l"; then
      echo "VERDICT: FAIL — transition callback never fired."
      verdict=1
    fi
  done
  [ "$verdict" = 0 ] || { echo "--- dry log ---"; echo "$log_dry" | tail -30; return 1; }

  local m_dry m_fx
  m_dry=$(md5sum "$WORK/probe-dry.wav" | cut -d' ' -f1)
  m_fx=$(md5sum "$WORK/probe-fx.wav" | cut -d' ' -f1)
  if [ "$m_dry" = "$m_fx" ]; then
    echo "VERDICT: FAIL — fx render is bit-identical to dry (operators are no-ops in-callback)."
    return 1
  fi
  echo "VERDICT: PASS — filter.rc + comb instantiate inside the cross callback and audibly alter the render."
  echo "  dry: $m_dry"
  echo "  fx:  $m_fx"
}

# cross_stamps reads a verified whole-track grid (verified_grid), so any mode
# that lifts the cross stamps from radio.liq needs these three with them. No
# handoff in a harness carries a grid probe, so each lookup answers no_grid.
grid_helpers() {
  local radio="$HERE/../liquidsoap/radio.liq"
  grep -m1 '^subhttp_grid_proofs = ' "$radio"
  grep -m1 '^no_grid = ' "$radio"
  awk '/^def verified_grid\(m, fname\) =$/{on=1} on{print} on&&/^end$/{exit}' "$radio"
}

rms_table() { # rms_table <wav> — RMS per 0.5 s window so envelope shape is visible
  ffprobe -v error -f lavfi "amovie=$1,astats=metadata=1:reset=22050,ametadata=print:key=lavfi.astats.Overall.RMS_level" -show_entries frame_tags=lavfi.astats.Overall.RMS_level -of csv=p=0 2>/dev/null \
    | awk '{printf "%5.1fs  %s dB\n", NR*0.5, $0}'
}

segment_rms() { # segment_rms <wav> <start-seconds> <duration-seconds>
  ffmpeg -hide_banner -nostats -ss "$2" -t "$3" -i "$1" \
    -af astats=metadata=0:reset=0 -f null - 2>&1 \
    | awk '/Overall/{overall=1} overall && /RMS level dB/{print $NF; exit}'
}

render() {
  local a_in="$1" b_in="$2" mode="${3:-all}"
  # Normalise inputs to WAV so the container needs no codecs beyond PCM.
  # A: a mid-song slice ending where the transition fires (its "outro" here);
  # B: the track's real opening (what rises under the effect).
  ffmpeg -v error -y -ss 45 -i "$a_in" -ar 44100 -ac 2 -t 50 "$WORK/ra.wav"
  ffmpeg -v error -y -i "$b_in" -ar 44100 -ac 2 -t 40 "$WORK/rb.wav"

  cat > "$WORK/render.liq" <<'LIQ'
# Phase-1 render: the a→b transition with the production envelope logic. Keep the
# closures in lockstep with liquidsoap/radio.liq's dj_transition. Envelopes must
# be pure functions of source.elapsed() (audio time) so they render correctly
# under sync="none"; wall-clock thread envelopes do not.
settings.log.stdout := true
settings.log.level := 3

mode = environment.get("MODE")   # dry | sweep | washout | both | blend | dissolve | chop | loop
sweep_on   = mode == "sweep"   or mode == "both"
washout_on = mode == "washout" or mode == "both"
blend_on   = mode == "blend"
dissolve_on = mode == "dissolve"
chop_on    = mode == "chop"
loop_on    = mode == "loop"
# radio.liq's equal-power switch (EP=false renders the blend and the loop on
# their linear faders, as a station with the switch off airs them).
eq_on      = environment.get(default="true", "EP") == "true"
eq_blend   = eq_on and blend_on
eq_loop    = eq_on and loop_on
loop_bar   = float_of_string(default=2.0, environment.get(default="2.0", "BAR"))

q = request.queue(id="q")
q.push(request.create("/work/ra.wav"))
q.push(request.create("/work/rb.wav"))

# radio.liq's equal_power_fade, for the blend's two sides and the loop's
# incoming one.
half_pi = acos(-1.) / 2.
def equal_power_fade(~span, ~rising, s) =
  def gain() =
    e = source.elapsed(s)
    x = if span <= 0. then 1. else e / span end
    x = if x < 0. then 0. elsif x > 1. then 1. else x end
    if rising then pow(sin(half_pi * x), 1.5) else cos(half_pi * x) end
  end
  amplify(override=null, gain, s)
end

def t(a, b) =
  d = 12.
  log("RENDER: transition fired mode=#{mode} d=#{d}")
  a_src =
    if washout_on then
      fade.out(duration=d, type="exp", a.source)
    elsif sweep_on or chop_on then
      fade.out(duration=d, type="log", a.source)
    elsif loop_on then
      a.source
    elsif eq_blend then
      equal_power_fade(span=d, rising=false, a.source)
    else
      fade.out(duration=d, a.source)
    end
  a_src =
    if sweep_on then
      sweep_src = a_src
      def sweep_cut() =
        e = source.elapsed(sweep_src)
        e = if e < 0. then 0. else e end
        t_close = 0.45 * d
        t_hold  = 0.55 * d
        t_back  = 0.85 * d
        # Dive to the floor, touch it briefly, then partially re-open as the
        # incoming takes over: a sustained floor reads as "the track went quiet".
        depth =
          if e < t_close then
            x = e / t_close
            3.0 * x * x - 2.0 * x * x * x
          elsif e < t_hold then
            1.0
          elsif e < t_back then
            x = (e - t_hold) / (t_back - t_hold)
            1.0 - 0.6 * (3.0 * x * x - 2.0 * x * x * x)
          else
            0.4
          end
        9000.0 * pow(1100.0 / 9000.0, depth)
      end
      # Engage ramp + makeup, in lockstep with radio.liq's sweep LEVEL block.
      def sweep_engage() =
        e = source.elapsed(sweep_src)
        e = if e < 0. then 0. else e end
        t_eng = 0.06 * d
        x = if e >= t_eng then 1.0 else e / t_eng end
        3.0 * x * x - 2.0 * x * x * x
      end
      def sweep_gain() =
        e = source.elapsed(sweep_src)
        e = if e < 0. then 0. else e end
        g_early = 1.12
        g_late  = 0.88
        t_from = 0.40 * d
        t_to   = 0.70 * d
        g =
          if e <= t_from then g_early
          elsif e >= t_to then g_late
          else
            x = (e - t_from) / (t_to - t_from)
            g_early + (3.0 * x * x - 2.0 * x * x * x) * (g_late - g_early)
          end
        1.0 + sweep_engage() * (g - 1.0)
      end
      # Parallel dry bleed, the "never goes quiet" guarantee. Wetness on cascaded
      # stages multiplies the dry path, so a wetness cap can't hold a floor; an
      # explicit dry branch around a full-wet chain keeps 30% of the untouched
      # track in the mix however deep the cutoff dives.
      swept = filter.rc(frequency=sweep_cut, mode="low", wetness=1.,
                filter.rc(frequency=sweep_cut, mode="low", wetness=1., a_src))
      # Built on tracks, as radio.liq (the per-frame `remaining` walk).
      sweep_in = source.tracks(a_src)
      sweep_mix = track.audio.add(normalize=false,
        [track.audio.amplify(override=null, fun () -> 1.0 - 0.70 * sweep_engage(), sweep_in.audio),
         track.audio.amplify(override=null, fun () -> 0.75 * sweep_engage(), source.tracks(swept).audio)])
      source(sweep_in.{audio = track.audio.amplify(override=null, sweep_gain, sweep_mix)})
    else a_src end
  a_src =
    if blend_on then
      ha_src = a_src
      def blend_hp() =
        e = source.elapsed(ha_src)
        e = if e < 0. then 0. else e end
        t_end = 0.65 * d
        x = if e >= t_end then 1.0 else e / t_end end
        sxx = 3.0 * x * x - 2.0 * x * x * x
        30.0 * pow(1800.0 / 30.0, sxx)
      end
      blend_low = filter.rc(frequency=blend_hp, mode="low", wetness=1., a_src)
      # Built on tracks (see the dissolve block): the subtraction as track
      # operators under one muxer, where the source-level add and amplify
      # walked the faded track three times a frame. Same operators and
      # summation order, bit-identical render; the old add relayed the
      # outgoing metadata twice, this relays it once.
      blend_in = source.tracks(a_src)
      source(blend_in.{audio = track.audio.add(normalize=false,
        [blend_in.audio, track.audio.amplify(override=null, -1., source.tracks(blend_low).audio)])})
    else a_src end
  a_src =
    if washout_on then
      # WASHOUT — keep in lockstep with radio.liq's washout block: the un-faded
      # track thrown into a four-stage doubling cascade (fifteen repeats), the
      # send subtracted once, the repeats darkened, summed with the exp-faded dry.
      wash_src = a_src
      wd = 0.30                                # radio.liq's default tap
      t_ring = if 15. * wd < 0.5 * d then 15. * wd else 0.5 * d end
      tap_db = 0. - 24. * wd / t_ring
      tap_db = if tap_db < -6. then -6. else tap_db end
      tap_pow = pow(10., tap_db / 10.)
      taps_pow = tap_pow * (1. - pow(tap_pow, 15.)) / (1. - tap_pow)
      send_peak = pow(10., -4. / 20.) / sqrt(taps_pow)
      def wash_send() =
        e = source.elapsed(wash_src)
        e = if e < 0. then 0. else e end
        t_swell = 0.07 * d
        t_close = 0.35 * d
        if e < t_swell then
          x = e / t_swell
          send_peak * (3.0 * x * x - 2.0 * x * x * x)
        elsif e < t_close then send_peak
        elsif e < t_close + wd then
          x = (e - t_close) / wd
          send_peak * (1.0 - (3.0 * x * x - 2.0 * x * x * x))
        else 0.0 end
      end
      def wash_fb(stage) =
        fun () -> begin
          e = source.elapsed(wash_src)
          e = if e < 0. then 0. else e end
          fb_on = stage * tap_db
          fb_off = -90.0
          t_hold = 0.85 * d
          t_rel  = 0.97 * d
          if e < t_hold then fb_on
          elsif e < t_rel then fb_on + ((e - t_hold) / (t_rel - t_hold)) * (fb_off - fb_on)
          else fb_off end
        end
      end
      def tail_cut() =
        e = source.elapsed(wash_src)
        e = if e < 0. then 0. else e end
        t_from = 0.35 * d
        t_to   = 0.90 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        s = 3.0 * x * x - 2.0 * x * x * x
        9000.0 * pow(3000.0 / 9000.0, s)
      end
      def tail_wet() =
        e = source.elapsed(wash_src)
        e = if e < 0. then 0. else e end
        t_on = 0.20 * d
        x = if e >= t_on then 1.0 else e / t_on end
        3.0 * x * x - 2.0 * x * x * x
      end
      # Built on tracks, as radio.liq (the per-frame `remaining` walk).
      wash_in = source.tracks(a_src)
      sent = track.audio.amplify(override=null, wash_send, source.tracks(a.source).audio)
      tail = track.audio.comb(delay=wd, feedback=wash_fb(1.), sent)
      tail = track.audio.comb(delay=2.0 * wd, feedback=wash_fb(2.), tail)
      tail = track.audio.comb(delay=4.0 * wd, feedback=wash_fb(4.), tail)
      tail = track.audio.comb(delay=8.0 * wd, feedback=wash_fb(8.), tail)
      tail = track.audio.add(normalize=false, [tail, track.audio.amplify(override=null, -1., sent)])
      washed = source({audio = tail})
      washed = filter.rc(frequency=tail_cut, mode="low", wetness=tail_wet,
                 filter.rc(frequency=tail_cut, mode="low", wetness=tail_wet, washed))
      source(wash_in.{audio = track.audio.add(normalize=false, [wash_in.audio, source.tracks(washed).audio])})
    else a_src end
  # DISSOLVE — keep in lockstep with radio.liq's dissolve block: 4 parallel
  # combs at mutually prime delays, shared swell/hold/release feedback, ONE
  # -4x dry subtraction for the whole cluster (#1565), cascaded darkening
  # lowpass, late makeup.
  a_src =
    if dissolve_on then
      diss_src = a_src
      def diss_fb() =
        e = source.elapsed(diss_src)
        e = if e < 0. then 0. else e end
        fb_max = -0.5
        fb_off = -90.0
        t_swell = 0.10 * d
        t_hold  = 0.80 * d
        t_rel   = 0.93 * d
        if e < t_swell then
          x = e / t_swell
          s = 3.0 * x * x - 2.0 * x * x * x
          fb_off + s * (fb_max - fb_off)
        elsif e < t_hold then fb_max
        elsif e < t_rel then fb_max + ((e - t_hold) / (t_rel - t_hold)) * (fb_off - fb_max)
        else fb_off end
      end
      def diss_gain() =
        e = source.elapsed(diss_src)
        e = if e < 0. then 0. else e end
        g_max = 1.3
        t_from = 0.25 * d
        t_to   = 0.50 * d
        if e <= t_from then 1.0
        elsif e >= t_to then g_max
        else
          x = (e - t_from) / (t_to - t_from)
          1.0 + (3.0 * x * x - 2.0 * x * x * x) * (g_max - 1.0)
        end
      end
      def diss_cut() =
        e = source.elapsed(diss_src)
        e = if e < 0. then 0. else e end
        t_from = 0.30 * d
        t_to   = 0.90 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        s = 3.0 * x * x - 2.0 * x * x * x
        7000.0 * pow(1200.0 / 7000.0, s)
      end
      def diss_wet() =
        e = source.elapsed(diss_src)
        e = if e < 0. then 0. else e end
        t_on = 0.10 * d
        x = if e >= t_on then 1.0 else e / t_on end
        3.0 * x * x - 2.0 * x * x * x
      end
      # Built on tracks, as radio.liq (the per-frame `remaining` walk).
      a_audio = source.tracks(a_src).audio
      taps = track.audio.add(normalize=false,
        [track.audio.comb(delay=0.089, feedback=diss_fb, a_audio),
         track.audio.comb(delay=0.113, feedback=diss_fb, a_audio),
         track.audio.comb(delay=0.151, feedback=diss_fb, a_audio),
         track.audio.comb(delay=0.181, feedback=diss_fb, a_audio),
         track.audio.amplify(override=null, -4., a_audio)])
      taps = track.audio.amplify(override=null, 0.7, taps)
      washed = source({audio = taps})
      washed = filter.rc(frequency=diss_cut, mode="low", wetness=diss_wet,
                 filter.rc(frequency=diss_cut, mode="low", wetness=diss_wet, washed))
      wash = track.audio.amplify(override=null, diss_gain, source.tracks(washed).audio)
      add(normalize=false, [a_src, source({audio = wash})])
    else a_src end
  # CHOP — keep in lockstep with radio.liq's chop block: compressed clock
  # dd=min(d,10) shared with the incoming fade, accelerating gate (beat →
  # eighths → sixteenth stutter), duty shrink, floor decay, smoothstep edges
  # (frame-stepped on air), engage ramp, master release. Fixed p=0.5 here (the
  # harness has no BPM). d=12 here, so the render exercises the d > 10 case.
  chop_dd = if d > 10. then 10. else d end
  a_src =
    if chop_on then
      p = 0.5
      dd = chop_dd
      chop_src = a_src
      def chop_gain() =
        e = source.elapsed(chop_src)
        e = if e < 0. then 0. else e end
        pp =
          if e < 0.40 * dd then p
          elsif e < 0.72 * dd then 0.5 * p
          else 0.25 * p
          end
        beat = int_of_float(e / pp)
        ph = e / pp - float_of_int(beat)
        t1 = 0.15 * dd
        t2 = 0.72 * dd
        duty =
          if e < t1 then
            x = e / t1
            1.0 - (3.0 * x * x - 2.0 * x * x * x) * 0.45
          elsif e < t2 then
            x = (e - t1) / (t2 - t1)
            0.55 - (3.0 * x * x - 2.0 * x * x * x) * 0.25
          else
            0.30
          end
        f_end = 0.25 * dd
        floor_g =
          if e >= f_end then 0.0
          else
            x = e / f_end
            0.45 * (1.0 - (3.0 * x * x - 2.0 * x * x * x))
          end
        eps = 0.012 / pp
        shape =
          if ph < eps then
            x = ph / eps
            3.0 * x * x - 2.0 * x * x * x
          elsif ph < duty then 1.0
          elsif ph < duty + eps then
            x = (ph - duty) / eps
            1.0 - (3.0 * x * x - 2.0 * x * x * x)
          else 0.0
          end
        g_gate = floor_g + (1.0 - floor_g) * shape
        t_eng = 0.08 * dd
        wet =
          if e >= t_eng then 1.0
          else
            x = e / t_eng
            3.0 * x * x - 2.0 * x * x * x
          end
        g = 1.0 - wet * (1.0 - g_gate)
        master =
          if e < 0.82 * dd then 1.0
          elsif e < 0.92 * dd then
            x = (e - 0.82 * dd) / (0.10 * dd)
            1.0 - (3.0 * x * x - 2.0 * x * x * x)
          else 0.0
          end
        g * master
      end
      # Built on tracks (see the dissolve block): the gate on the track under
      # one muxer, bit-identical render.
      chop_in = source.tracks(a_src)
      source(chop_in.{audio = track.audio.amplify(override=null, chop_gain, chop_in.audio)})
    else a_src end
  # LOOP — keep in lockstep with radio.liq's loop block: comb is a one-shot
  # feed-forward echo, so the loop is a cascade of doubling delays (taps at every
  # bar multiple), a hard dry gate after the capture pass, ride-out darkening
  # lowpass, and a complementary output ride leaving headroom for the incoming
  # fade. feedback=0.0 makes each delayed copy unity; the non-overlapping bar
  # slots need no global makeup. The bar is snapped to the frame grid and the
  # dry gate held one extra frame, because a comb never keeps its first frame
  # (radio.liq FRAME RULES). BAR defaults to 2.0 (no BPM stamp here).
  a_src =
    if loop_on then
      bar = loop_bar
      fd = frame.duration()
      bar = fd * float_of_int(int_of_float(bar / fd + 0.5))
      log("RENDER: loop bar=#{bar}")
      loop_src = a_src
      def loop_dry() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        if e < bar + 0.5 * fd then 1.0 else 0.0 end
      end
      def loop_cut() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        t_from = 0.45 * d
        t_to   = 0.90 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        s = 3.0 * x * x - 2.0 * x * x * x
        9000.0 * pow(2500.0 / 9000.0, s)
      end
      def loop_wet() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        t_on = bar + 0.15 * d
        x = if e >= t_on then 1.0 elsif e <= bar then 0.0 else (e - bar) / (0.15 * d) end
        3.0 * x * x - 2.0 * x * x * x
      end
      def loop_gain() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        if e >= d then 0.0 elsif eq_loop then cos(half_pi * e / d) else 1.0 - e / d end
      end
      # Built on tracks, as radio.liq (the per-frame `remaining` walk).
      loop_in = source.tracks(a_src)
      gated  = track.audio.amplify(override=null, loop_dry, loop_in.audio)
      looped = track.audio.comb(delay=bar, feedback=0.0, gated)
      looped = track.audio.comb(delay=2.0 * bar, feedback=0.0, looped)
      looped = if 4.0 * bar < d then track.audio.comb(delay=4.0 * bar, feedback=0.0, looped) else looped end
      looped = if 8.0 * bar < d then track.audio.comb(delay=8.0 * bar, feedback=0.0, looped) else looped end
      looped = source({audio = looped})
      looped = filter.rc(frequency=loop_cut, mode="low", wetness=loop_wet,
                 filter.rc(frequency=loop_cut, mode="low", wetness=loop_wet, looped))
      source(loop_in.{audio = track.audio.amplify(override=null, loop_gain, source.tracks(looped).audio)})
    else a_src end
  b_fade = if chop_on then chop_dd else d end
  b_src =
    if eq_blend or eq_loop then
      equal_power_fade(span=b_fade, rising=true, b.source)
    else
      fade.in(duration=b_fade, b.source)
    end
  b_src =
    if blend_on then
      bin_src = b_src
      def blend_lp() =
        e = source.elapsed(bin_src)
        e = if e < 0. then 0. else e end
        t_open = 0.70 * d
        x = if e >= t_open then 1.0 else e / t_open end
        sxx = 3.0 * x * x - 2.0 * x * x * x
        250.0 * pow(9000.0 / 250.0, sxx)
      end
      def blend_lp_wet() =
        e = source.elapsed(bin_src)
        e = if e < 0. then 0. else e end
        t_from = 0.70 * d
        t_to   = 0.82 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        1.0 - (3.0 * x * x - 2.0 * x * x * x)
      end
      filter.rc(frequency=blend_lp, mode="low", wetness=blend_lp_wet,
        filter.rc(frequency=blend_lp, mode="low", wetness=blend_lp_wet, bin_src))
    else b_src end
  b_src =
    if sweep_on then
      in_src = b_src
      def surf_cut() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_open = 0.30 * d
        x = if e >= t_open then 1.0 else e / t_open end
        s = 3.0 * x * x - 2.0 * x * x * x
        500.0 * pow(9000.0 / 500.0, s)
      end
      def surf_wet() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_from = 0.20 * d
        t_to   = 0.32 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        1.0 - (3.0 * x * x - 2.0 * x * x * x)
      end
      def bass_amt() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_from = 0.38 * d
        t_to   = 0.55 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        0.0 - (1.0 - (3.0 * x * x - 2.0 * x * x * x))
      end
      bsf = filter.rc(frequency=surf_cut, mode="low", wetness=surf_wet,
              filter.rc(frequency=surf_cut, mode="low", wetness=surf_wet, in_src))
      bsf_low = filter.rc(frequency=160., mode="low", wetness=1., bsf)
      bs_in = source.tracks(bsf)
      source(bs_in.{audio = track.audio.add(normalize=false,
        [bs_in.audio, track.audio.amplify(override=null, bass_amt, source.tracks(bsf_low).audio)])})
    else b_src end
  add(normalize=false, [a_src, b_src])
end

music = cross(duration=12., t, (q:source))
out = environment.get("OUT")
output.file(%wav, fallible=true, "/work/#{out}", music)
clock.assign_new(sync="none", [music])
thread.run(delay=40., fun() -> shutdown())
LIQ

  local modes
  case "$mode" in
    all) modes="dry sweep washout both blend dissolve chop loop" ;;
    loopcheck) modes="dry loop" ;;
    *)   modes="$mode" ;;
  esac
  for m in $modes; do
    echo "== render: $m =="
    liq render.liq -e MODE="$m" -e BAR="${BAR:-2.0}" -e EP="${EP:-true}" -e OUT="render-$m.wav" | grep -Ei "RENDER:|error|early computation" || true
    echo "--- RMS over time ($m) — transition region ---"
    rms_table "$WORK/render-$m.wav" 2>/dev/null | sed -n '90,140p' || true
    echo "wav: $WORK/render-$m.wav"
  done

  if [ "$mode" = loopcheck ]; then
    # ra.wav is 50s and cross() buffers its final 12s, so the transition starts
    # at 38s. The first 2s are Loop's capture pass (bar=2.0 in this harness).
    local dry_rms loop_rms delta
    dry_rms=$(segment_rms "$WORK/render-dry.wav" 38 2)
    loop_rms=$(segment_rms "$WORK/render-loop.wav" 38 2)
    [ -n "$dry_rms" ] && [ -n "$loop_rms" ] || { echo "LOOPCHECK FAIL — could not measure rendered RMS"; return 1; }
    delta=$(awk -v loop="$loop_rms" -v dry="$dry_rms" 'BEGIN { printf "%.2f", loop - dry }')
    printf 'Loop capture-pass RMS: dry=%s dB loop=%s dB delta=%s dB\n' "$dry_rms" "$loop_rms" "$delta"
    awk -v delta="$delta" 'BEGIN { if (delta < 0) delta = -delta; exit !(delta <= 1.0) }' \
      || { echo "LOOPCHECK FAIL — capture-pass level differs from plain crossfade by more than 1 dB"; return 1; }
    echo "LOOPCHECK PASS — capture-pass level is within 1 dB of plain crossfade"
  fi
}

loopcheck() {
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.1:duration=100:seed=1407" \
    -ar 44100 -ac 2 "$WORK/loopcheck-a.wav"
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.1:duration=45:seed=1408" \
    -ar 44100 -ac 2 "$WORK/loopcheck-b.wav"
  render "$WORK/loopcheck-a.wav" "$WORK/loopcheck-b.wav" loopcheck
}

# The REAL dj_transition, lifted whole from radio.liq (cross stamps, the
# equal-power fader and the transition itself), rendered with one gesture's
# flags annotated on the two tracks. The render() mirror above is for listening
# to real pairs; this is the copy that cannot drift.
gestures_lift() {
  local radio="$HERE/../liquidsoap/radio.liq"
  {
    grid_helpers
    awk '/^cross_prev_end = ref/{on=1} /^# The PRE-cross handle/{on=0} on' "$radio"
  } > "$WORK/gest-mixer.liq"
  grep -q '^def dj_transition(a, b) =$' "$WORK/gest-mixer.liq" && grep -q '^def equal_power_fade' "$WORK/gest-mixer.liq" \
    && grep -q '^def verified_grid' "$WORK/gest-mixer.liq" && grep -q '^no_grid = ' "$WORK/gest-mixer.liq" \
    && grep -q '^subhttp_grid_proofs = ' "$WORK/gest-mixer.liq" \
    || { echo "GESTURES FAIL — could not lift dj_transition and its helpers from radio.liq"; return 1; }
  cat > "$WORK/gest.liq" <<'LIQ'
settings.log.stdout := true
settings.log.level := 3
crossfade_duration = ref(12.0)
equal_power_crossfade = ref(environment.get(default="true", "EP") == "true")
%include "/work/gest-mixer.liq"
a_flags = environment.get(default="", "AFLAGS")
b_flags = environment.get(default="", "BFLAGS")
cross_sec = environment.get(default="12", "X")
sa = once(single("annotate:title=\"A\",liq_cross_duration=\"#{cross_sec}\"#{a_flags}:/work/#{environment.get('A')}"))
sb = once(single("annotate:title=\"B\"#{b_flags}:/work/#{environment.get('B')}"))
music = sequence([sa, sb])
music = metadata.map(update=true, strip=true, fun (m) -> cross_stamps(m), music)
music = cross(duration=crossfade_duration(), persist_override=true, dj_transition, music)
output.file(%wav, fallible=true, "/work/#{environment.get('OUT')}", music)
clock.assign_new(sync="none", [music])
thread.run(delay=20., fun() -> shutdown())
LIQ
}

gest_render() { # gest_render <out> <a.wav> <b.wav> <a-flags> <b-flags> [EP] [cross seconds]
  local log
  log=$(liq gest.liq -e OUT="$1" -e A="$2" -e B="$3" -e AFLAGS="$4" -e BFLAGS="$5" -e EP="${6:-true}" -e X="${7:-12}") \
    || { echo "$log" | grep -v "Using: " | tail -8 | cut -c1-300; return 1; }
  if echo "$log" | grep -Eqi "early computation|Error [0-9]|exception"; then
    echo "$log" | grep -v "Using: " | tail -8 | cut -c1-300; return 1
  fi
}

gest_rms() { # gest_rms <wav> <start> <duration> — RMS dB, -200 for silence
  ffmpeg -hide_banner -nostats -ss "$2" -t "$3" -i "$WORK/$1" -af astats=metadata=0:reset=0 -f null - 2>&1 \
    | awk '/Overall/{o=1} o && /RMS level dB/{v=$NF; print (v ~ /inf/) ? -200 : v; f=1; exit} END{if(!f) print "x"}'
}

gestures() {
  gestures_lift || return 1
  # Uncorrelated pink noise both sides: A 60 s, B 40 s, so the 12 s seam starts
  # at 48 s of the render.
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.1:duration=60:seed=1407" -ar 44100 -ac 2 "$WORK/gest-a.wav"
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.1:duration=40:seed=1408" -ar 44100 -ac 2 "$WORK/gest-b.wav"
  ffmpeg -v error -y -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 40 "$WORK/gest-sil.wav"
  # A 60 ms 1 kHz burst one second into the seam, and nothing else.
  ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=60" \
    -af "volume='if(between(t,49.0,49.06),4,0)':eval=frame" -ar 44100 -ac 2 "$WORK/gest-burst.wav"

  local fail=0 name aflags bflags ep lo hi top
  # name | outgoing flags | incoming flags | equal-power | the band the seam's
  # LOWEST second must sit in, and the highest any second may reach, in dB
  # against the steady level. The band has a floor and a ceiling: the floor
  # catches a hole, the ceiling a gesture that stopped shaping the seam (and,
  # on the -linear rows, a switch that no longer falls back to linear).
  while IFS='|' read -r name aflags bflags ep lo hi top; do
    [ -n "$name" ] || continue
    gest_render "gest-$name.wav" gest-a.wav gest-b.wav "$aflags" "$bflags" "$ep" \
      || { echo "GESTURES FAIL — $name did not render"; fail=1; continue; }
    local ref min=99 max=-99 row="" t v
    ref=$(gest_rms "gest-$name.wav" 15 20)
    for t in 48 49 50 51 52 53 54 55 56 57 58 59; do
      v=$(gest_rms "gest-$name.wav" "$t" 1)
      [ "$v" != x ] && [ "$ref" != x ] || { echo "GESTURES FAIL — $name: could not measure the render"; fail=1; continue 2; }
      v=$(awk -v v="$v" -v r="$ref" 'BEGIN{printf "%.1f", v-r}')
      row="$row $v"
      min=$(awk -v a="$min" -v b="$v" 'BEGIN{print (b<a)?b:a}')
      max=$(awk -v a="$max" -v b="$v" 'BEGIN{print (b>a)?b:a}')
    done
    printf '  %-14s%s   (lowest %s, allowed %s..%s; highest %s, allowed %s)\n' "$name" "$row" "$min" "$lo" "$hi" "$max" "$top"
    awk -v min="$min" -v max="$max" -v lo="$lo" -v hi="$hi" -v top="$top" 'BEGIN{exit !(min >= lo && min <= hi && max <= top)}' \
      || { echo "GESTURES FAIL — $name leaves its level band"; fail=1; }
  done <<'ROWS'
plain||||-1.5|0.0|1.0
plain-linear|||false|-4.0|-2.0|1.0
sweep||,liq_sweep="true"||-4.5|-1.5|1.0
washout|,liq_washout="true",liq_washout_delay="0.30"|||-7.5|-3.5|1.0
washout-sweep|,liq_washout="true",liq_washout_delay="0.30"|,liq_sweep="true"||-8.0|-3.5|1.0
blend||,liq_blend="true"||-4.7|-2.0|1.0
blend-linear||,liq_blend="true"|false|-7.0|-5.0|1.0
dissolve||,liq_dissolve="true"||-3.5|0.0|2.5
chop||,liq_chop="true",liq_chop_period="0.5"||-5.0|-1.5|1.0
loop|,liq_loop="true",liq_loop_bar="2.0"|||-3.5|-1.0|1.0
loop-linear|,liq_loop="true",liq_loop_bar="2.0"||false|-5.5|-3.5|1.0
ROWS

  # THE WASHOUT'S TAIL. One burst a second into the seam must come back as
  # fifteen repeats, one per tap, each quieter than the last, and then nothing:
  # the cascade's taps multiply out to exactly fifteen, and a sixteenth would
  # mean a stage is ringing on.
  if gest_render gest-tail.wav gest-burst.wav gest-sil.wav ',liq_washout="true",liq_washout_delay="0.30"' ""; then
    local k prev=0 heard=0 falling=1 t v last
    for k in $(seq 1 15); do
      t=$(awk -v k="$k" 'BEGIN{printf "%.3f", 49.0 + k * 0.3}')
      v=$(gest_rms gest-tail.wav "$t" 0.08)
      awk -v v="$v" 'BEGIN{exit !(v != "x" && v > -90)}' && heard=$((heard + 1))
      [ "$k" = 1 ] || awk -v v="$v" -v p="$prev" 'BEGIN{exit !(v < p)}' || falling=0
      prev=$v
    done
    last=$(gest_rms gest-tail.wav "$(awk 'BEGIN{printf "%.3f", 49.0 + 16 * 0.3}')" 0.5)
    printf '  washout tail: %s of 15 repeats heard, each under the last: %s, after the fifteenth: %s dB\n' \
      "$heard" "$([ "$falling" = 1 ] && echo yes || echo no)" "$last"
    [ "$heard" = 15 ] && [ "$falling" = 1 ] && awk -v v="$last" 'BEGIN{exit !(v != "x" && v < -90)}' \
      || { echo "GESTURES FAIL — the washout's tail is not fifteen falling repeats and then silence"; fail=1; }
  else
    echo "GESTURES FAIL — the washout tail did not render"; fail=1
  fi

  # A SHORT SEAM. A two-second overlap is shorter than the tail's ring, so the
  # per-tap step is at its 6 dB bound and the send is scaled up to match: the
  # un-faded track must still never reach the mix. Quarter-second windows
  # across the seam (58 to 60 s) stay at or under the steady level.
  if gest_render gest-short.wav gest-a.wav gest-b.wav ',liq_washout="true",liq_washout_delay="0.30"' "" true 2; then
    local sref smax=-99 t v
    sref=$(gest_rms gest-short.wav 15 20)
    for t in 58.00 58.25 58.50 58.75 59.00 59.25 59.50 59.75; do
      v=$(gest_rms gest-short.wav "$t" 0.25)
      smax=$(awk -v a="$smax" -v v="$v" -v r="$sref" 'BEGIN{d = v - r; print (d > a) ? d : a}')
    done
    printf '  washout over a 2 s seam: loudest quarter second %+.1f dB against the steady level (allowed +1.5)\n' "$smax"
    awk -v m="$smax" 'BEGIN{exit !(m <= 1.5 && m > -20)}' \
      || { echo "GESTURES FAIL — the washout over a short seam leaves its band"; fail=1; }
  else
    echo "GESTURES FAIL — the short washout did not render"; fail=1
  fi

  # THE COMB'S PEAK. The send is sized for repeats whose POWERS add, which is
  # what a track that does not repeat itself gives. A tone that repeats exactly
  # at the tap (100 Hz, thirty cycles in 0.30 s) adds in AMPLITUDE instead: the
  # worst case there is, measured +5.0 dB over the track for about three
  # seconds (half a hertz off the peak it is 5 to 10 dB under). It is bounded
  # here so a change to the send or the step cannot raise it unnoticed; the bus
  # compressor is what meets it on air.
  ffmpeg -v error -y -f lavfi -i "sine=frequency=100:duration=60" -af volume=0.4 -ar 44100 -ac 2 "$WORK/gest-peak.wav"
  if gest_render gest-peaked.wav gest-peak.wav gest-sil.wav ',liq_washout="true",liq_washout_delay="0.30"' ""; then
    local pref pmax=-99 t v
    pref=$(gest_rms gest-peaked.wav 15 20)
    for t in 48 49 50 51 52 53 54 55; do
      v=$(gest_rms gest-peaked.wav "$t" 1)
      pmax=$(awk -v a="$pmax" -v v="$v" -v r="$pref" 'BEGIN{d = v - r; print (d > a) ? d : a}')
    done
    printf '  washout on a tone at the comb peak: loudest second %+.1f dB against the steady level (allowed +6.0)\n' "$pmax"
    awk -v m="$pmax" 'BEGIN{exit !(m <= 6.0 && m > -20)}' \
      || { echo "GESTURES FAIL — the washout's worst case on a tone at the tap is over its bound"; fail=1; }
  else
    echo "GESTURES FAIL — the comb-peak washout did not render"; fail=1
  fi

  [ "$fail" = 0 ] || return 1
  echo "GESTURES PASS — every gesture holds its level band on the mixer's own dj_transition, and the washout rings out"
}

xdur() {
  # Which track's liq_cross_duration governs a transition? Stamp 12s on the
  # outgoing track against a cross default of 4s: a callback logging d=12 for a→b
  # with a 78s output proves a track's stamp governs its OWN end. The washout
  # canvas stands on this (the queue computes prev→item compatibility, but the
  # stamp rules item→next).
  gen_tones
  ffmpeg -v error -y -i "$WORK/a.wav" -t 50 -af apad=whole_dur=50 "$WORK/ra.wav"
  ffmpeg -v error -y -i "$WORK/b.wav" -t 40 -af apad=whole_dur=40 "$WORK/rb.wav"
  cat > "$WORK/xdur.liq" <<'LIQ'
settings.log.stdout := true
settings.log.level := 3
q = request.queue(id="q")
q.push(request.create('annotate:liq_cross_duration="12":/work/ra.wav'))
q.push(request.create("/work/rb.wav"))
def t(a, b) =
  d = float_of_string(default=4., a.metadata["liq_cross_duration"])
  log("XDUR: transition d=#{d} (a stamped 12, default 4)")
  add(normalize=false, [fade.out(duration=d, a.source), fade.in(duration=d, b.source)])
end
music = cross(duration=4., persist_override=true, t, q)
output.file(%wav, fallible=true, "/work/xdur.wav", music)
clock.assign_new(sync="none", [music])
thread.run(delay=30., fun() -> shutdown())
LIQ
  local log duration
  log=$(liq xdur.liq)
  echo "$log" | grep -E "XDUR|rror" || true
  grep -q "XDUR: transition d=12.0" <<<"$log" \
    || { echo "XDUR FAIL — the outgoing track's duration stamp did not reach its transition"; return 1; }
  duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$WORK/xdur.wav")
  echo "output duration (78 = buffer followed a's stamp; 86 = it didn't):"
  echo "$duration"
  awk -v duration="$duration" 'BEGIN { exit !(duration >= 77.9 && duration <= 78.1) }' \
    || { echo "XDUR FAIL — output duration shows the stamped outgoing buffer was not retained"; return 1; }
  echo "XDUR PASS — the outgoing track owns its stamped end-of-track buffer"
}

xchain() {
  # Do cross's buffers follow each track's OWN stamp along a chain? Two tracks
  # (xdur) cannot see it: the 2.4.5 lag only shows from the third transition on,
  # where each tail used to be sized by the stamp of the track two back. Five
  # tones with distinct stamps run through the OLD wiring (raw
  # liq_cross_duration) and the NEW one (cross_stamps + strip_cross_stamps,
  # lifted verbatim from radio.liq so the harness cannot drift from the mixer).
  # Repeated files are new airings, while injected metadata repeats within an
  # airing must retain its original incoming stamp. Unstamped jingles use the
  # station default. Expected durations come from the input, not the rewrite.
  local f
  for f in 1 2 3 4 5; do
    [ -f "$WORK/x$f.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=$((220 + f * 110)):duration=30" -af volume=-12dB -ar 44100 -ac 2 "$WORK/x$f.wav"
  done
  { grid_helpers; awk '/^cross_prev_end = ref/{on=1} /^# BUFFER SIZING/{on=0} on' "$HERE/../liquidsoap/radio.liq"; } > "$WORK/xchain-stamps.liq"
  grep -q "def strip_cross_stamps" "$WORK/xchain-stamps.liq" \
    || { echo "XCHAIN FAIL — could not lift cross_stamps/strip_cross_stamps out of radio.liq"; return 1; }
  cat > "$WORK/xchain.liq" <<'LIQ'
settings.log.stdout := true
settings.log.level := 3
crossfade_duration = ref(5.0)
mode = environment.get(default="new", "MODE")
scenario = environment.get(default="distinct", "SCENARIO")
q = request.queue(id="q")
repeated = scenario == "repeated-file" or scenario == "repeated-jingle"
jingles = scenario == "repeated-jingle"
tracks = [
  ("x1", "/work/x1.wav", "4"),
  ("x2", "/work/x2.wav", if jingles then "" else "9" end),
  ("x3", if repeated then "/work/x2.wav" else "/work/x3.wav" end,
         if jingles then "" else "3" end),
  ("x4", "/work/x4.wav", "7"),
  ("x5", "/work/x5.wav", "6")
]
list.iter(fun ((title, fname, stamp)) -> begin
  expected = if stamp == "" then string(crossfade_duration()) else stamp end
  uri = 'annotate:title="#{title}",liq_cross_duration="#{stamp}",expected_cross="#{expected}":#{fname}'
  ignore(q.push(request.create(uri)))
end, tracks)
if scenario == "metadata-replay" then
  q.on_position(position=1., synchronous=true, fun (_, m) -> begin
    log("XCHAIN REPLAY: #{m['title']}")
    q.insert_metadata(new_track=false, m)
  end)
end
%include "/work/xchain-stamps.liq"
def t(a, b) =
  key = if mode == "new" then "liq_cross_end_duration" else "liq_cross_duration" end
  stamp = float_of_string(default=crossfade_duration(), a.metadata[key])
  expected = float_of_string(default=crossfade_duration(), a.metadata["expected_cross"])
  ra = source.remaining(a.source)
  rb = source.remaining(b.source)
  if b.metadata["title"] != "" then
    log("XCHAIN: #{a.metadata['title']} -> #{b.metadata['title']} expected=#{expected} stamp=#{stamp} a_buf=#{ra} b_buf=#{rb}")
  end
  d = if mode == "new" then min(ra, rb) else stamp end
  out = add(normalize=false, [fade.out(duration=d, initial_metadata=a.metadata, a.source),
                              fade.in(duration=d, initial_metadata=b.metadata, b.source)])
  if mode == "new" then strip_cross_stamps(out) else out end
end
music = if mode == "new" then metadata.map(update=true, strip=true, cross_stamps, q) else q end
music = cross(duration=crossfade_duration(), persist_override=true, t, music)
output.file(%wav, fallible=true, "/work/xchain-#{scenario}-#{mode}.wav", music)
clock.assign_new(sync="none", [music])
thread.run(delay=25., fun() -> shutdown())
LIQ
  local scenario m log bad=0
  for scenario in distinct repeated-file repeated-jingle metadata-replay; do
    for m in old new; do
      # The old distinct chain is the reference for the original buffer lag.
      [ "$m" = new ] || [ "$scenario" = distinct ] || continue
      echo "== $scenario ($m)"
      log=$(liq xchain.liq -e MODE=$m -e SCENARIO=$scenario) || { echo "$log"; return 1; }
      echo "$log" | grep -E "XCHAIN:|XCHAIN REPLAY:|rror" || true
      if [ "$m" = new ]; then
        # Buffers sit one 0.02 s frame under the stamp at most.
        echo "$log" | grep "XCHAIN:" | awk '{
          for (i = 1; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
          if (v["stamp"] != v["expected"] || v["a_buf"] < v["expected"] - 0.05 || v["a_buf"] > v["expected"] + 0.05 || v["b_buf"] < v["expected"] - 0.05 || v["b_buf"] > v["expected"] + 0.05) bad++
          n++
        } END { exit !(n == 4 && bad == 0) }' || bad=1
        if [ "$scenario" = metadata-replay ]; then
          [ "$(echo "$log" | grep -c 'XCHAIN REPLAY:')" = 5 ] || bad=1
        fi
      fi
    done
  done
  [ "$bad" = 0 ] || { echo "XCHAIN FAIL — a transition did not buffer its outgoing track's own stamp"; return 1; }
  echo "XCHAIN PASS — every transition buffers its outgoing stamp on both sides"
}

loopgaps() {
  # A steady tone makes every repeat seam visible: a clean tape loop holds a
  # flat envelope (only the slow ride-out), a dropout reads as a hole. ra.wav
  # is 50s and cross() buffers its final 12s, so the transition starts at 38s;
  # the window stops at 80% of d, before the ride-out has taken the level down.
  ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=100" -af volume=-12dB \
    -ar 44100 -ac 2 "$WORK/loopgaps-a.wav"
  ffmpeg -v error -y -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 45 "$WORK/loopgaps-b.wav"
  local bar holes bad=0
  for bar in 2.0 1.87; do
    BAR="$bar" render "$WORK/loopgaps-a.wav" "$WORK/loopgaps-b.wav" loop >/dev/null
    holes=$(ffprobe -v error -f lavfi \
      "amovie=$WORK/render-loop.wav,atrim=start=38:end=47.6,asetnsamples=n=220:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level" \
      -show_entries frame_tags=lavfi.astats.Overall.RMS_level -of csv=p=0 2>/dev/null \
      | awk '{ v[NR] = ($0 ~ /inf/) ? -200 : $0 + 0 }
             END {
               n = 0
               for (i = 11; i <= NR - 10; i++) {
                 m = -999
                 for (j = i - 10; j <= i + 10; j++) if (v[j] > m) m = v[j]
                 if (v[i] < m - 6) n++
               }
               print n
             }')
    printf 'Loop bar=%s: %s window(s) of 5 ms more than 6 dB under their neighbours\n' "$bar" "$holes"
    [ "$holes" = 0 ] || bad=1
  done
  [ "$bad" = 0 ] || { echo "LOOPGAPS FAIL — the loop drops out at a repeat seam"; return 1; }
  echo "LOOPGAPS PASS — every repeat seam is gapless"
}

jingleseam() {
  # A stinger sits upstream of cross, so on A -> J -> B the J -> B seam reads
  # B's entry flag. The arming lines, the jingle mark and the cross-stamp
  # rewrite are LIFTED from radio.liq so the harness cannot drift from the
  # mixer; each seam logs what it armed.
  gen_tones
  { grid_helpers; awk '/^cross_prev_end = ref/{on=1} /^# BUFFER SIZING/{on=0} on' "$HERE/../liquidsoap/radio.liq"; } > "$WORK/jseam-stamps.liq"
  grep -E '^  (boundary_fading|jingle_out|washing|looping|sweeping|dissolving|chopping|blending) = ' \
    "$HERE/../liquidsoap/radio.liq" > "$WORK/jseam-arming.liq"
  local mark
  mark=$(grep -m1 -oE 'metadata\.map\(update=true, fun \(_\) -> \[\("subwave_jingle", "true"\)\]' "$HERE/../liquidsoap/radio.liq")
  [ "$(wc -l < "$WORK/jseam-arming.liq")" = 8 ] && [ -n "$mark" ] && grep -q "def cross_stamps" "$WORK/jseam-stamps.liq" \
    || { echo "JINGLESEAM FAIL — could not lift the arming lines / jingle mark / cross stamps from radio.liq"; return 1; }
  {
    cat <<'LIQ'
settings.log.stdout := true
settings.log.level := 3
crossfade_duration = ref(3.0)
scenario = environment.get(default="jingle", "SCENARIO")
# single() resolves a static file before the clock starts; a request.queue
# resolves asynchronously and `sequence` skips one that is not ready yet,
# which reorders the seams from run to run.
sa = once(single('annotate:title="A":/work/a.wav'))
sb = once(single('annotate:title="B",liq_sweep="true":/work/b.wav'))
sj = once(single('annotate:title="J":/work/a.wav'))
LIQ
    echo "jingle = ${mark}, sj)"
    cat <<'LIQ'
music = if scenario == "jingle" then sequence([sa, jingle, sb]) else sequence([sa, sb]) end
%include "/work/jseam-stamps.liq"
def t(a, b) =
%include "/work/jseam-arming.liq"
  log("JSEAM: #{a.metadata['title']} -> #{b.metadata['title']} jingle_out=#{jingle_out} sweeping=#{sweeping} chopping=#{chopping} dissolving=#{dissolving} blending=#{blending}")
  d = min(source.remaining(a.source), source.remaining(b.source))
  add(normalize=false, [fade.out(duration=d, a.source), fade.in(duration=d, b.source)])
end
music = metadata.map(update=true, strip=true, cross_stamps, music)
music = cross(duration=crossfade_duration(), persist_override=true, t, music)
output.file(%wav, fallible=true, on_stop=shutdown, "/work/jseam.wav", music)
clock.assign_new(sync="none", [music])
LIQ
  } > "$WORK/jseam.liq"
  local log_j log_d
  log_j=$(liq jseam.liq -e SCENARIO=jingle) || { echo "$log_j"; return 1; }
  log_d=$(liq jseam.liq -e SCENARIO=direct) || { echo "$log_d"; return 1; }
  echo "$log_j" "$log_d" | grep -E "JSEAM:|rror" | grep -v "loading cache" || true
  grep -q "JSEAM: A -> J jingle_out=false sweeping=false" <<<"$log_j" \
    && grep -q "JSEAM: J -> B jingle_out=true sweeping=false chopping=false dissolving=false blending=false" <<<"$log_j" \
    && grep -q "JSEAM: A -> B jingle_out=false sweeping=true" <<<"$log_d" \
    || { echo "JINGLESEAM FAIL — an entry gesture fired on the jingle's seam, or stopped arming on a direct one"; return 1; }
  echo "JINGLESEAM PASS — the jingle's seam is a plain fade; the direct seam still arms B's sweep"
}

# jdry_render <stinger.wav> <cross seconds> <out name> — A, the stinger, B through
# the seam block LIFTED from radio.liq, rendered to $WORK/<out>.wav.
jdry_render() {
  awk '/^  seam =$/{on=1} on{print} on&&/^    end$/{exit}' "$HERE/../liquidsoap/radio.liq" > "$WORK/jdry-seam.liq"
  local mark
  mark=$(grep -m1 -oE 'metadata\.map\(update=true, fun \(_\) -> \[\("subwave_jingle", "true"\)\]' "$HERE/../liquidsoap/radio.liq")
  grep -q "jingle_in" "$WORK/jdry-seam.liq" && [ -n "$mark" ] \
    || { echo "JINGLEDRY FAIL — could not lift the seam block / jingle mark from radio.liq"; return 1; }
  {
    cat <<'LIQ'
settings.log.stdout := true
settings.log.level := 2
sa = once(single('annotate:title="A":/work/a.wav'))
sb = once(single('annotate:title="B":/work/b.wav'))
LIQ
    echo "sj = once(single('annotate:title=\"J\":/work/$1'))"
    echo "jingle = ${mark}, sj)"
    cat <<'LIQ'
music = sequence([sa, jingle, sb])
def t(a, b) =
  jingle_out = a.metadata["subwave_jingle"] == "true"
  jingle_in = b.metadata["subwave_jingle"] == "true"
  d = min(source.remaining(a.source), source.remaining(b.source))
  a_source = fade.out(duration=d, initial_metadata=a.metadata, a.source)
  b_source = fade.in(duration=d, initial_metadata=b.metadata, b.source)
%include "/work/jdry-seam.liq"
  seam
end
LIQ
    echo "music = cross(duration=$2., persist_override=true, t, music)"
    echo "output.file(%wav, fallible=true, on_stop=shutdown, \"/work/$3.wav\", music)"
    echo 'clock.assign_new(sync="none", [music])'
  } > "$WORK/$3.liq"
  liq "$3.liq" > "$WORK/$3.log" || { cat "$WORK/$3.log"; return 1; }
}

# jdry_band <render> <freq> <start> — mean level of one tone over 400 ms, whole dB.
jdry_band() {
  local v
  v=$(ffmpeg -v info -ss "$3" -t 0.4 -i "$WORK/$1.wav" -af "bandpass=f=$2:width_type=h:w=60,volumedetect" -f null - 2>&1 \
    | sed -n 's/.*mean_volume: \(-\{0,1\}[0-9]*\).*/\1/p')
  echo "${v:--99}"
}

jingledry() {
  # Tones sit near -36 dB through the band filter; "at level" is -38 or above,
  # "gone" is -55 or below.
  gen_tones
  [ -f "$WORK/j.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=2.8" -af volume=-12dB -ar 44100 -ac 2 "$WORK/j.wav"
  [ -f "$WORK/jlong.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=8" -af volume=-12dB -ar 44100 -ac 2 "$WORK/jlong.wav"

  # A stinger shorter than the crossfade. A is 12 s; its tail fades over the
  # stinger's 2.8 s (9.2 -> 12.0), then the stinger runs 12.0 -> 14.8. Blended,
  # it was already at level by 11.4 and gone by 12.0.
  jdry_render j.wav 10 jdry || return 1
  local early head mid under
  early=$(jdry_band jdry 1000 11.4); head=$(jdry_band jdry 1000 12.0)
  mid=$(jdry_band jdry 1000 13.2); under=$(jdry_band jdry 440 12.0)
  echo "short stinger: before its start ${early} dB, head ${head} dB, middle ${mid} dB, outgoing under it ${under} dB"
  [ "$early" -le -55 ] && [ "$head" -ge -38 ] && [ "$mid" -ge -38 ] && [ "$under" -le -55 ] \
    || { echo "JINGLEDRY FAIL — the stinger is blended into the outgoing track's fade instead of following it"; return 1; }

  # A stinger longer than the crossfade (8 s under a 3 s cross): it runs
  # 12.0 -> 20.0 and must keep its last second, with B starting dry after it.
  jdry_render jlong.wav 3 jdrylong || return 1
  local tail bhead bearly
  tail=$(jdry_band jdrylong 1000 19.4); bhead=$(jdry_band jdrylong 880 20.2); bearly=$(jdry_band jdrylong 880 19.4)
  echo "long stinger: its last second ${tail} dB, next track under it ${bearly} dB, next track's head ${bhead} dB"
  # 880 Hz sits close to the stinger's 1000 Hz, so the filter leaks about -47 dB
  # of the stinger into B's band; B itself mixed under would read near -36.
  [ "$tail" -ge -38 ] && [ "$bearly" -le -44 ] && [ "$bhead" -ge -38 ] \
    || { echo "JINGLEDRY FAIL — the end of a long stinger is faded, or the next track is mixed under it"; return 1; }
  echo "JINGLEDRY PASS — a stinger airs dry after the outgoing track's fade and keeps its own ending"
}

# Equal-power crossfade (J4). Two halves, both LIFTED from radio.liq so the
# harness cannot drift from the mixer:
#   1. the curve: equal_power_fade over two independent pink noises against
#      the linear fade.in/fade.out pair, measured at the middle of the cross.
#      Linear powers add to 0.5 there (-3 dB); equal-power must hold within
#      1 dB of the steady level and never rise more than 1.5 dB above it.
#      The incoming alone (out of silence) must also arrive no faster than the
#      linear fade-in over the first quarter of the cross: a quiet ending into
#      a loud start is a fade-in from silence, and a curve that brings the
#      incoming up early made it abrupt (heard on air).
#      The incoming carrying a per-track liq_amplify (as every analysed track
#      does on air, applied before the cross like radio.liq) must take that
#      gain ONCE and still follow the curve: within 0.5 dB of the unannotated
#      incoming minus the gain, every half-second from 1 s into the cross to
#      5 s after it. amplify's default override would replace the curve with
#      the gain (no fade-in, then a step of that gain at the end of the cross).
#   2. the seam rule: equal_power_seam must be true for a plain song-to-song
#      seam only. A stem-blend clip seam, a jingle, a bed, a pause break or any
#      gesture flag keeps the linear curve (a clip is rendered FROM the tracks
#      it joins, so equal-power over it would sum time-aligned copies, +3 dB).
eqpower() {
  mkdir -p "$WORK"
  local radio="$HERE/../liquidsoap/radio.liq"
  awk '/^half_pi = /{on=1} on{print} on&&/^end$/{exit}' "$radio" > "$WORK/eqp-fade.liq"
  grep -q 'def equal_power_fade' "$WORK/eqp-fade.liq" \
    || { echo "EQPOWER FAIL — could not lift equal_power_fade out of radio.liq"; return 1; }
  { grep -E '^  jingle_(out|in) = ' "$radio"
    awk '/^  def flagged\(m, k\)/{on=1} on{print} on&&/liq_blend"\)$/{exit}' "$radio"; } > "$WORK/eqp-rule.liq"
  grep -q 'equal_power_seam =' "$WORK/eqp-rule.liq" \
    || { echo "EQPOWER FAIL — could not lift the equal_power_seam rule out of radio.liq"; return 1; }

  [ -f "$WORK/eqp-a.wav" ] || ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:seed=11:amplitude=0.25" -t 16 -ar 44100 -ac 2 "$WORK/eqp-a.wav"
  [ -f "$WORK/eqp-b.wav" ] || ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:seed=97:amplitude=0.25" -t 16 -ar 44100 -ac 2 "$WORK/eqp-b.wav"
  [ -f "$WORK/eqp-s.wav" ] || ffmpeg -v error -y -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 16 "$WORK/eqp-s.wav"
  local mode src
  for mode in lin ep linin epin epgain; do
    # Name the silent-outgoing modes: a `*in` glob also matches `lin`, which
    # turned the linear reference into a fade-in out of silence.
    src=a; case "$mode" in linin|epin|epgain) src=s ;; esac
    bsrc='single("/work/eqp-b.wav")'
    [ "$mode" = epgain ] && bsrc='single("annotate:liq_amplify=\"-6 dB\":/work/eqp-b.wav")'
    cat > "$WORK/eqp-$mode.liq" <<LIQ
settings.frame.audio.samplerate := 44100
$(cat "$WORK/eqp-fade.liq")
d = 10.
def trans(a, b) =
  if "$mode" == "ep" or "$mode" == "epin" or "$mode" == "epgain" then
    add(normalize=false, [equal_power_fade(span=d, rising=false, a.source), equal_power_fade(span=d, rising=true, b.source)])
  else
    add(normalize=false, [fade.out(duration=d, a.source), fade.in(duration=d, b.source)])
  end
end
s = amplify(override="liq_amplify", 1., sequence([once(single("/work/eqp-$src.wav")), once($bsrc)]))
s = cross(duration=d, trans, s)
output.file(%wav, fallible=true, on_stop=shutdown, "/work/eqp-$mode.wav", s)
LIQ
  done
  liq eqp-lin.liq > "$WORK/eqp-lin.log" 2>&1 &
  liq eqp-ep.liq > "$WORK/eqp-ep.log" 2>&1 &
  liq eqp-linin.liq > "$WORK/eqp-linin.log" 2>&1 &
  liq eqp-epin.liq > "$WORK/eqp-epin.log" 2>&1 &
  liq eqp-epgain.liq > "$WORK/eqp-epgain.log" 2>&1 &
  wait
  # Steady = A's body (1..5 s) and B's (17..21 s); the cross runs 6..16 s.
  local res
  res=$(for mode in lin ep; do
    ffmpeg -v error -i "$WORK/eqp-$mode.wav" -af "asetnsamples=n=4410,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:file=-" -f null - 2>/dev/null \
      | awk -v m="$mode" -F= '/RMS_level/{v[n++]=$2} END{
          s=0;c=0; for(i=10;i<50;i++){s+=10^(v[i]/10);c++} for(i=170;i<210;i++){s+=10^(v[i]/10);c++} st=10*log(s/c)/log(10);
          s=0;c=0; for(i=105;i<115;i++){s+=10^(v[i]/10);c++} mid=10*log(s/c)/log(10)-st;
          mx=-99; for(i=62;i<158;i+=10){s=0;for(j=i;j<i+10;j++)s+=10^(v[j]/10); x=10*log(s/10)/log(10)-st; if(x>mx)mx=x}
          printf "%s %.2f %.2f\n", m, mid, mx }'
  done)
  echo "$res" | awk '{printf "  %-3s midpoint %+.1f dB, loudest second of the cross %+.1f dB (vs steady)\n", $1, $2, $3}'
  echo "$res" | awk '$1=="lin"{ok=($2<=-2.0 && $2>=-4.5)} $1=="ep"{okp=($2>=-1.0 && $2<=1.0 && $3<=1.5)} END{exit !(ok && okp)}' \
    || { echo "EQPOWER FAIL — the linear pair should dip ~3 dB mid-cross and equal-power hold within 1 dB"; return 1; }
  # The incoming out of silence, first quarter of the cross (6.0 .. 8.5 s).
  local early
  early=$(for mode in linin epin; do
    ffmpeg -hide_banner -nostats -ss 6.0 -t 2.5 -i "$WORK/eqp-$mode.wav" -af astats=metadata=0:reset=0 -f null - 2>&1 \
      | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}'
  done | paste -sd' ')
  echo "$early" | awk '{printf "  incoming out of silence, first quarter: linear %.1f dB, equal-power %.1f dB\n", $1, $2}'
  echo "$early" | awk 'NF == 2 {ok = ($2 <= $1 + 0.5)} END {exit !ok}' \
    || { echo "EQPOWER FAIL — the equal-power incoming rises faster than the linear fade-in"; return 1; }
  # The incoming with liq_amplify -6 dB vs without, 7..21 s in 0.5 s windows
  # (the cross runs 6..16 s): the gain once, on the same curve, everywhere.
  local gain
  gain=$(for mode in epin epgain; do
    ffmpeg -v error -i "$WORK/eqp-$mode.wav" -af "asetnsamples=n=22050,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:file=-" -f null - 2>/dev/null \
      | awk -F= '/RMS_level/{v[n++]=$2} END{for(i=14;i<42;i++) printf "%s ", v[i]; print ""}'
  done | awk 'NR==1{for(i=1;i<=NF;i++)a[i]=$i; n=NF} NR==2{w=0; for(i=1;i<=n;i++){d=a[i]-$i-6; if(d<0)d=-d; if(d>w)w=d}; printf "%.2f\n", w}')
  echo "  incoming with liq_amplify -6 dB: worst half-second off (unannotated - 6 dB) by $gain dB"
  awk -v w="$gain" 'BEGIN{exit !(w != "" && w <= 0.5)}' \
    || { echo "EQPOWER FAIL — a per-track liq_amplify replaces the equal-power curve on the incoming"; return 1; }

  cat > "$WORK/eqp-rule-run.liq" <<LIQ
equal_power_crossfade = ref(true)
fails = ref(0)
def check(name, am, bm, on, expect) =
  equal_power_crossfade := on
  a = {metadata=am}
  b = {metadata=bm}
$(sed 's/^/  /' "$WORK/eqp-rule.liq")
  if equal_power_seam != expect then
    fails := fails() + 1
    print("EQRULE MISMATCH #{name}: got #{equal_power_seam}, expected #{expect}")
  else
    print("EQRULE ok #{name}: #{equal_power_seam}")
  end
end
song = [("title", "A song")]
check("song to song", song, song, true, true)
check("setting off", song, song, false, false)
check("into a stem-blend clip", song, [("subwave_clip", "1")], true, false)
check("out of a stem-blend clip", [("subwave_clip", "1")], song, true, false)
check("into a jingle", song, [("subwave_jingle", "true")], true, false)
check("out of a jingle", [("subwave_jingle", "true")], song, true, false)
check("into a bed", song, [("subwave_kind", "bed")], true, false)
check("out of a pause break", [("subwave_kind", "pause-talk")], song, true, false)
check("washout", [("liq_washout", "true")], song, true, false)
check("loop", [("liq_loop", "true")], song, true, false)
check("sweep", song, [("liq_sweep", "true")], true, false)
check("dissolve", song, [("liq_dissolve", "true")], true, false)
check("chop", song, [("liq_chop", "true")], true, false)
check("blend", song, [("liq_blend", "true")], true, false)
check("show-boundary fade", [("liq_show_fade", "true")], song, true, true)
print("EQRULE fails=#{fails()}")
shutdown()
LIQ
  local out
  out=$(liq eqp-rule-run.liq 2>&1 | grep 'EQRULE')
  echo "$out" | sed 's/^/  /'
  echo "$out" | grep -q 'EQRULE fails=0' \
    || { echo "EQPOWER FAIL — equal_power_seam arms on a seam that must stay linear (or misses a plain one)"; return 1; }
  echo "EQPOWER PASS — equal-power holds the level through a plain crossfade, and only song-to-song seams take it"
}

# ampgain — a transition gain must not pick up the incoming track's liq_amplify.
# Every analysed track reaches the cross with a per-track loudness gain in its
# `liq_amplify` metadata (applied once, before the cross, as in radio.liq).
# Liquidsoap's `amplify` replaces its own factor with that metadata unless it
# is called with override=null, so a gesture gain on the incoming side becomes
# the track gain applied a second time. The sweep's bass swap is the incoming
# gain that shows it: lifted from radio.liq, rendered with the incoming plain
# and with liq_amplify "-6 dB", its low band (< 100 Hz) must sit exactly 6 dB
# down (within 0.5 dB) in every 1 s window from the start of the cross to 3 s
# after it, skipping windows under -60 dB (the fade-in's first second, where a
# 16-bit render's quantisation floor, not the gain, sets the difference). The same block with override=null stripped is rendered too and must
# FAIL that tolerance, so the check is proven to see the bug (the fx renders
# elsewhere push un-annotated files and cannot).
ampgain() {
  mkdir -p "$WORK"
  local radio="$HERE/../liquidsoap/radio.liq"
  awk '/^  # SWEEP, incoming side/{on=1} on{print} on&&/^    end$/{exit}' "$radio" > "$WORK/amp-fixed.liq"
  grep -q 'bass_amt' "$WORK/amp-fixed.liq" \
    || { echo "AMPGAIN FAIL — could not lift the sweep's incoming side out of radio.liq"; return 1; }
  sed 's/amplify(override=null, /amplify(/g' "$WORK/amp-fixed.liq" > "$WORK/amp-bug.liq"
  [ -f "$WORK/amp-s.wav" ] || ffmpeg -v error -y -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 20 "$WORK/amp-s.wav"
  [ -f "$WORK/amp-b.wav" ] || ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:seed=5:amplitude=0.25" -t 30 -ar 44100 -ac 2 "$WORK/amp-b.wav"
  local v ann b
  for v in fixed bug; do for ann in plain gain; do
    b='single("/work/amp-b.wav")'
    [ "$ann" = gain ] && b='single("annotate:liq_amplify=\"-6 dB\":/work/amp-b.wav")'
    cat > "$WORK/amp-$v-$ann.liq" <<LIQ
settings.frame.audio.samplerate := 44100
d = 12.
def tr(a, b) =
  sweeping = true
  b_source = fade.in(duration=d, b.source)
$(cat "$WORK/amp-$v.liq")
  add(normalize=false, [fade.out(duration=d, a.source), b_source])
end
s = amplify(override="liq_amplify", 1., sequence([once(single("/work/amp-s.wav")), once($b)]))
s = cross(duration=d, tr, s)
output.file(%wav, fallible=true, on_stop=shutdown, "/work/amp-$v-$ann.wav", s)
LIQ
    liq "amp-$v-$ann.liq" > "$WORK/amp-$v-$ann.log" 2>&1 &
  done; done
  wait
  # The cross runs 8..20 s. Low band, 1 s windows 8..22 s: worst |gain - plain + 6|.
  lowband() {
    ffmpeg -v error -i "$WORK/amp-$1.wav" -af "lowpass=f=100,lowpass=f=100,asetnsamples=n=44100,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:file=-" -f null - 2>/dev/null \
      | awk -F= '/RMS_level/{v[n++]=$2} END{for(i=8;i<23;i++) printf "%s ", v[i]; print ""}'
  }
  worst() {
    { lowband "$1-plain"; lowband "$1-gain"; } | awk 'NR==1{for(i=1;i<=NF;i++)a[i]=$i; n=NF} NR==2{w=0; for(i=1;i<=n;i++){if(a[i]<-60)continue; d=a[i]-$i-6; if(d<0)d=-d; if(d>w)w=d}; printf "%.2f\n", w}'
  }
  local wf wb
  wf=$(worst fixed); wb=$(worst bug)
  echo "  sweep bass swap, incoming with liq_amplify -6 dB: worst 1 s window off (plain - 6 dB) by $wf dB (radio.liq), $wb dB (override=null stripped)"
  awk -v w="$wb" 'BEGIN{exit !(w != "" && w > 1.0)}' \
    || { echo "AMPGAIN FAIL — the check cannot see the bug: the stripped block also holds -6 dB"; return 1; }
  awk -v w="$wf" 'BEGIN{exit !(w != "" && w <= 0.5)}' \
    || { echo "AMPGAIN FAIL — a transition gain on the incoming picks up its liq_amplify"; return 1; }
  echo "AMPGAIN PASS — the incoming's liq_amplify applies once; the sweep's gains ignore it"
}

# sweepstep — the sweep must
# not change the level when it engages, and must hold the blend within 1 dB of
# the linear plain crossfade, while still choking the outgoing's highs. The
# a-side and b-side sweep blocks are LIFTED from radio.liq so the harness cannot
# drift from the mixer. Deterministic pink noise, A and B at the same level.
sweepstep_render() { # sweepstep_render <mode dry|sweep> <out>
  # Drop the last run's output first, so a failed render is never measured.
  rm -f "$WORK/$2"
  cat > "$WORK/sweepstep.liq" <<LIQ
settings.log.stdout := true
settings.log.level := 2
q = request.queue(id="q")
q.push(request.create("/work/sweepstep-a.wav"))
q.push(request.create("/work/sweepstep-b.wav"))
def t(a, b) =
  d = 12.
  sweeping = $( [ "$1" = sweep ] && echo true || echo false )
  a_source =
    if sweeping then fade.out(duration=d, type="log", a.source)
    else fade.out(duration=d, a.source) end
$(cat "$WORK/sweepstep-a.liq")
  b_source = fade.in(duration=d, b.source)
$(cat "$WORK/sweepstep-b.liq")
  add(normalize=false, [a_source, b_source])
end
music = cross(duration=12., t, (q:source))
output.file(%wav, fallible=true, "/work/$2", music)
clock.assign_new(sync="none", [music])
thread.run(delay=40., fun() -> shutdown())
LIQ
  local log
  log=$(liq sweepstep.liq) || { echo "$log"; echo "SWEEPSTEP FAIL — the $1 render failed (Liquidsoap log above)"; return 1; }
}

sweepstep() {
  local src="$HERE/../liquidsoap/radio.liq"
  awk '/^  # SWEEP ENVELOPE/{on=1} on{print} on&&/^    end$/{exit}' "$src" > "$WORK/sweepstep-a.liq"
  awk '/^  # SWEEP, incoming side/{on=1} on{print} on&&/^    end$/{exit}' "$src" > "$WORK/sweepstep-b.liq"
  grep -q 'sweep_cut' "$WORK/sweepstep-a.liq" && grep -q 'surf_cut' "$WORK/sweepstep-b.liq" \
    || { echo "SWEEPSTEP FAIL — could not lift the sweep blocks from radio.liq"; return 1; }
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:seed=1:duration=50" -af volume=-14dB -ar 44100 -ac 2 "$WORK/sweepstep-a.wav"
  ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:seed=2:duration=40" -af volume=-14dB -ar 44100 -ac 2 "$WORK/sweepstep-b.wav"
  sweepstep_render dry sweepstep-dry.wav || return 1
  sweepstep_render sweep sweepstep-sweep.wav || return 1
  # A is 50 s and cross() buffers its final 12 s: the blend runs 38 s -> 50 s.
  local fail=0 x0 delta
  diff_db() { # diff_db <start> <len> [filter] — sweep minus dry, dB; fails when either side measures nothing
    local f="${3:-anull}" a b
    a=$(ffmpeg -hide_banner -nostats -ss "$1" -t "$2" -i "$WORK/sweepstep-dry.wav" -af "$f,astats=metadata=0:reset=0" -f null - 2>&1 | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}')
    b=$(ffmpeg -hide_banner -nostats -ss "$1" -t "$2" -i "$WORK/sweepstep-sweep.wav" -af "$f,astats=metadata=0:reset=0" -f null - 2>&1 | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}')
    # A short or silent render reads empty or -inf, which awk would score as a
    # 0 dB difference and pass.
    [[ "$a" =~ ^-?[0-9]+(\.[0-9]+)?$ && "$b" =~ ^-?[0-9]+(\.[0-9]+)?$ ]] || return 1
    awk -v a="$a" -v b="$b" 'BEGIN { printf "%.2f", b - a }'
  }
  delta=$(diff_db 38.0 0.25) || { echo "SWEEPSTEP FAIL — no level measured at the engage (a render came out short or silent)"; return 1; }
  echo "engage (first 0.25 s): ${delta} dB against the linear fade"
  awk -v d="$delta" 'BEGIN { exit !(d >= -0.5 && d <= 0.5) }' || { echo "SWEEPSTEP FAIL — the level steps when the sweep engages"; fail=1; }
  for x0 in 38 39 40 41 42 43 44 45 46 47 48 49; do
    delta=$(diff_db "$x0" 1) || { echo "SWEEPSTEP FAIL — no level measured at ${x0} s (a render came out short or silent)"; return 1; }
    echo "  ${x0}-$((x0 + 1)) s: ${delta} dB"
    awk -v d="$delta" 'BEGIN { exit !(d >= -1.0 && d <= 1.0) }' || { echo "SWEEPSTEP FAIL — blend level off the linear fade by more than 1 dB at ${x0} s"; fail=1; }
  done
  # Still a sweep: the outgoing's highs are choked mid-blend.
  # 40-42 s: the cutoff is diving while the outgoing still carries the blend
  # (the linear fade's highs come mostly from it here); later the incoming is
  # fully open and its own highs fill the band.
  delta=$(diff_db 40 2 "highpass=f=4000,highpass=f=4000") || { echo "SWEEPSTEP FAIL — no high-band level measured at 40 s"; return 1; }
  echo "highs (>4 kHz) mid-blend: ${delta} dB against the linear fade"
  awk -v d="$delta" 'BEGIN { exit !(d <= -6.0) }' || { echo "SWEEPSTEP FAIL — the sweep no longer chokes the highs"; fail=1; }
  [ "$fail" = 0 ] && echo "SWEEPSTEP PASS — no step at the engage, blend within 1 dB of the linear fade, highs still choked"
  return "$fail"
}

# DUCK DEPTH — the voice duck must still duck. smooth_add_track is a copy of
# the pinned image's stdlib smooth_add with `normal` on tracks, and a rewrite
# can type-check and air no duck at all (the 2.5 stdlib's `on_select` form does
# exactly that on 2.4.6). Lifts the duck_voice default, smooth_add_track and
# the voice layer's own call from radio.liq verbatim, puts a steady 2 kHz tone
# under a 300 Hz "voice" clip that starts at 5 s and ends at 11 s, and reads
# the tone's band alone: it must dip to the configured depth (20*log10(p),
# -13.2 dB at the shipped 0.22) while the voice plays and come back after.
duckdepth() {
  mkdir -p "$WORK"
  local radio="$HERE/../liquidsoap/radio.liq"
  local p
  p=$(sed -n 's/^duck_voice = ref(\([0-9.]*\))$/\1/p' "$radio")
  [[ "$p" =~ ^[0-9]*\.?[0-9]+$ ]] \
    || { echo "DUCKDEPTH FAIL — could not read the duck_voice default out of radio.liq"; return 1; }
  awk '/^def smooth_add_track\(/{on=1} on{print} on&&/^end$/{exit}' "$radio" > "$WORK/duck-def.liq"
  grep -q 'def smooth_add_track' "$WORK/duck-def.liq" \
    || { echo "DUCKDEPTH FAIL — could not lift smooth_add_track out of radio.liq"; return 1; }
  awk '/^bus_tracks = source.tracks\(music_bus\)$/{on=1} on{print} on&&/^\)$/{exit}' "$radio" > "$WORK/duck-call.liq"
  grep -q 'special=voice' "$WORK/duck-call.liq" \
    || { echo "DUCKDEPTH FAIL — could not lift the voice duck's call out of radio.liq"; return 1; }

  [ -f "$WORK/duck-music.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=2000:duration=20" -af volume=-12dB -ar 44100 -ac 2 "$WORK/duck-music.wav"
  [ -f "$WORK/duck-voice.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=300:duration=6" -af volume=-12dB -ar 44100 -ac 2 "$WORK/duck-voice.wav"
  cat > "$WORK/duck.liq" <<LIQ
settings.frame.audio.samplerate := 44100
duck_voice = ref($p)
$(cat "$WORK/duck-def.liq")
# Fade out now (S7) rides the voice duck's normal side: 1 outside a fade.
def fade_out_gain() = 1. end
music_bus = once(single("/work/duck-music.wav"))
# The voice becomes available at 5 s of the clock, as a pushed voice_queue
# clip does, and unavailable when it ends.
voice = switch(track_sensitive=false,
  [({source.time(music_bus) >= 5.}, once(single("/work/duck-voice.wav")))])
$(cat "$WORK/duck-call.liq")
radio = source(bus_tracks.{audio = ducked})
radio = max_duration(18., radio)
clock.assign_new(sync="none", [radio])
output.file(%wav, fallible=true, on_stop=shutdown, "/work/duck.wav", radio)
LIQ
  local log
  log=$(liq duck.liq) || { echo "$log" | tail -20; echo "DUCKDEPTH FAIL — the render crashed"; return 1; }

  band() { # band <start> <dur>: RMS of the music tone's band alone
    ffmpeg -hide_banner -nostats -ss "$1" -t "$2" -i "$WORK/duck.wav" \
      -af "highpass=f=1200,highpass=f=1200,astats=metadata=0:reset=0" -f null - 2>&1 \
      | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}'
  }
  local before during after voice
  before=$(band 1 3); during=$(band 7 3); after=$(band 13 3)
  voice=$(ffmpeg -hide_banner -nostats -ss 7 -t 3 -i "$WORK/duck.wav" \
    -af "lowpass=f=600,lowpass=f=600,astats=metadata=0:reset=0" -f null - 2>&1 \
    | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}')
  # A short or silent render reads empty or -inf, which awk would score as 0.
  for v in "$before" "$during" "$after" "$voice"; do
    [[ "$v" =~ ^-?[0-9]+(\.[0-9]+)?$ ]] \
      || { echo "DUCKDEPTH FAIL — no level measured (a render came out short or silent)"; return 1; }
  done
  local want dip back
  want=$(awk -v p="$p" 'BEGIN { printf "%.2f", 20 * log(p) / log(10) }')
  dip=$(awk -v a="$before" -v b="$during" 'BEGIN { printf "%.2f", b - a }')
  back=$(awk -v a="$before" -v b="$after" 'BEGIN { printf "%.2f", b - a }')
  echo "  music band: ${before} dB before, ${dip} dB under the voice (want ${want}, p=${p}), ${back} dB after; voice band ${voice} dB"
  local fail=0
  awk -v d="$dip" -v w="$want" 'BEGIN { x = d - w; if (x < 0) x = -x; exit !(x <= 1.5) }' \
    || { echo "DUCKDEPTH FAIL — the music did not dip to the configured depth under the voice"; fail=1; }
  awk -v d="$back" 'BEGIN { if (d < 0) d = -d; exit !(d <= 0.5) }' \
    || { echo "DUCKDEPTH FAIL — the music did not come back after the voice"; fail=1; }
  awk -v v="$voice" -v a="$before" 'BEGIN { exit !(v >= a - 3) }' \
    || { echo "DUCKDEPTH FAIL — the voice did not air over the music"; fail=1; }
  [ "$fail" = 0 ] && echo "DUCKDEPTH PASS — the music ducks to ${want} dB under the voice and recovers after"
  return "$fail"
}

# SFX LEVEL: a stinger must air at its own level. smooth_add_track plays its
# special at 1 - p while it holds the programme at p, so the sound-effects
# layer (p = 0.7) aired every stinger at 0.3, 10.5 dB under its file and
# 7.4 dB under the music it sits on: an operator's press answered ok and was
# not heard (#1689 raised the pre-gain from 0.7 to 1.0 and left this). Lifts
# smooth_add_track and the layer's own lines from radio.liq, puts a steady
# 2 kHz tone under a 300 Hz "stinger" from 5 s to 8 s, and reads each band
# alone: the stinger within 1.5 dB of its file's level, the music down to p
# under it and back after.
sfxlevel() {
  mkdir -p "$WORK"
  local radio="$HERE/../liquidsoap/radio.liq"
  awk '/^def smooth_add_track\(/{on=1} on{print} on&&/^end$/{exit}' "$radio" > "$WORK/sfx-def.liq"
  grep -q 'def smooth_add_track' "$WORK/sfx-def.liq" \
    || { echo "SFXLEVEL FAIL — could not lift smooth_add_track out of radio.liq"; return 1; }
  awk '/^sfx_duck = /{on=1} on{print} on&&/^\)$/{exit}' "$radio" > "$WORK/sfx-call.liq"
  grep -q 'special=sfx_bed' "$WORK/sfx-call.liq" && grep -q '^sfx_bed = ' "$WORK/sfx-call.liq" \
    || { echo "SFXLEVEL FAIL — could not lift the sound-effects layer out of radio.liq"; return 1; }
  local p
  p=$(sed -n 's/^sfx_duck = \([0-9.]*\)$/\1/p' "$WORK/sfx-call.liq")
  [[ "$p" =~ ^[0-9]*\.?[0-9]+$ ]] \
    || { echo "SFXLEVEL FAIL — could not read sfx_duck out of radio.liq"; return 1; }

  [ -f "$WORK/duck-music.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=2000:duration=20" -af volume=-12dB -ar 44100 -ac 2 "$WORK/duck-music.wav"
  [ -f "$WORK/sfx-stinger.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=300:duration=3" -af volume=-12dB -ar 44100 -ac 2 "$WORK/sfx-stinger.wav"
  cat > "$WORK/sfx.liq" <<LIQ
settings.frame.audio.samplerate := 44100
$(cat "$WORK/sfx-def.liq")
music_bus = once(single("/work/duck-music.wav"))
radio = source.tracks(music_bus).audio
# The stinger becomes available at 5 s of the clock, as a pushed sfx_queue
# clip does, and unavailable when it ends.
sfx_queue = switch(track_sensitive=false,
  [({source.time(music_bus) >= 5.}, once(single("/work/sfx-stinger.wav")))])
$(cat "$WORK/sfx-call.liq")
radio = source(source.tracks(music_bus).{audio = radio})
radio = max_duration(14., radio)
clock.assign_new(sync="none", [radio])
output.file(%wav, fallible=true, on_stop=shutdown, "/work/sfx.wav", radio)
LIQ
  local log
  log=$(liq sfx.liq) || { echo "$log" | tail -20; echo "SFXLEVEL FAIL — the render crashed"; return 1; }

  lvl() { # lvl <file> <start> <dur> <filter>: RMS through the filter
    ffmpeg -hide_banner -nostats -ss "$2" -t "$3" -i "$1" \
      -af "$4,astats=metadata=0:reset=0" -f null - 2>&1 \
      | awk '/Overall/{o=1} o && /RMS level dB/{print $NF; exit}'
  }
  local hi="highpass=f=1200,highpass=f=1200" lo="lowpass=f=600,lowpass=f=600,lowpass=f=600"
  local before during after stinger file
  before=$(lvl "$WORK/sfx.wav" 1 3 "$hi"); during=$(lvl "$WORK/sfx.wav" 5.8 1.8 "$hi"); after=$(lvl "$WORK/sfx.wav" 10 3 "$hi")
  stinger=$(lvl "$WORK/sfx.wav" 5.8 1.8 "$lo"); file=$(lvl "$WORK/sfx-stinger.wav" 0.5 1.8 "$lo")
  for v in "$before" "$during" "$after" "$stinger" "$file"; do
    [[ "$v" =~ ^-?[0-9]+(\.[0-9]+)?$ ]] \
      || { echo "SFXLEVEL FAIL — no level measured (a render came out short or silent)"; return 1; }
  done
  local want dip back off
  want=$(awk -v p="$p" 'BEGIN { printf "%.2f", 20 * log(p) / log(10) }')
  dip=$(awk -v a="$before" -v b="$during" 'BEGIN { printf "%.2f", b - a }')
  back=$(awk -v a="$before" -v b="$after" 'BEGIN { printf "%.2f", b - a }')
  off=$(awk -v a="$file" -v b="$stinger" 'BEGIN { printf "%.2f", b - a }')
  echo "  stinger: ${stinger} dB on air against ${file} dB in its file (${off} dB); music ${dip} dB under it (want ${want}, p=${p}), ${back} dB after"
  local fail=0
  awk -v d="$off" 'BEGIN { if (d < 0) d = -d; exit !(d <= 1.5) }' \
    || { echo "SFXLEVEL FAIL — the stinger did not air at its own level"; fail=1; }
  awk -v d="$dip" -v w="$want" 'BEGIN { x = d - w; if (x < 0) x = -x; exit !(x <= 1.5) }' \
    || { echo "SFXLEVEL FAIL — the music did not dip to p under the stinger"; fail=1; }
  awk -v d="$back" 'BEGIN { if (d < 0) d = -d; exit !(d <= 0.5) }' \
    || { echo "SFXLEVEL FAIL — the music did not come back after the stinger"; fail=1; }
  [ "$fail" = 0 ] && echo "SFXLEVEL PASS — the stinger airs at its own level over music held at ${want} dB"
  return "$fail"
}

orphans() {
  # Liquidsoap 2.4.6 never frees an operator that was built and never wired in:
  # it stays as its own never-started clock (`ticks: 0` in `clock.dump`) and the
  # stream clock scans it every frame. A jingle seam reads the raw a.source /
  # b.source, so dj_transition must not build the faded/effected a_source /
  # b_source for it. This plays tracks and jingles through a cross with the
  # a_source / b_source / seam blocks LIFTED from radio.liq, then counts the
  # orphan clocks over the telnet `clock.dump` after a full GC. Before the fix
  # this left several (1,478 on air after 8 days); after it must be zero.
  local secs="${ORPHANS_SECS:-60}" rounds="${ORPHANS_ROUNDS:-3}" rl="$HERE/../liquidsoap/radio.liq" mark
  [ -f "$WORK/ot.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=440:duration=4" -af volume=-12dB -ar 44100 -ac 2 "$WORK/ot.wav"
  [ -f "$WORK/oj.wav" ] || ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=1.2" -af volume=-12dB -ar 44100 -ac 2 "$WORK/oj.wav"
  printf '/work/ot.wav\n' > "$WORK/orph-tracks.m3u"
  printf '/work/oj.wav\n' > "$WORK/orph-jingles.m3u"
  grep -E '^  (boundary_fading|jingle_out|jingle_in|washing|looping|sweeping|dissolving|chopping|blending) = ' "$rl" > "$WORK/orph-arming.liq"
  awk '/^half_pi = /{on=1} on{print} on&&/^end$/{exit}' "$rl" > "$WORK/orph-eqfade.liq"
  awk '/^  def flagged\(m, k\)/{on=1} on{print} on&&/liq_blend"\)$/{exit}' "$rl" > "$WORK/orph-eqrule.liq"
  # The gesture curve's three lines: the lifted a_source / b_source read them.
  grep -E '^  (eq_gesture|eq_blend|eq_loop) = ' "$rl" > "$WORK/orph-eqgest.liq"
  awk '/^  a_source =$/{n++} n==1{print} n==1&&/^    end$/{exit}' "$rl" > "$WORK/orph-a.liq"
  # The first b_source is either one line (`b_source = fade.in(...)`) or an if-block.
  awk '/^  b_source =/{ if ($0 ~ /fade\.in/) {print; exit} on=1 } on{print} on&&/^    end$/{exit}' "$rl" > "$WORK/orph-b.liq"
  awk '/^  seam =$/{on=1} on{print} on&&/^    end$/{exit}' "$rl" > "$WORK/orph-seam.liq"
  mark=$(grep -m1 -oE 'metadata\.map\(update=true, fun \(_\) -> \[\("subwave_jingle", "true"\)\]' "$rl")
  [ "$(wc -l < "$WORK/orph-arming.liq")" = 9 ] && [ -n "$mark" ] && [ -s "$WORK/orph-a.liq" ] \
    && [ "$(wc -l < "$WORK/orph-eqgest.liq")" = 3 ] \
    && grep -q 'def equal_power_fade' "$WORK/orph-eqfade.liq" && grep -q 'equal_power_seam =' "$WORK/orph-eqrule.liq" \
    && grep -q "fade.in" "$WORK/orph-b.liq" && grep -q "jingle_in" "$WORK/orph-seam.liq" \
    || { echo "ORPHANS FAIL — could not lift the arming lines / a_source / b_source / seam blocks from radio.liq"; return 1; }
  {
    cat <<'LIQ'
settings.log.stdout := true
settings.log.level := 2
settings.server.telnet := true
settings.server.telnet.bind_addr := "127.0.0.1"
settings.server.telnet.port := 1234
tracks = playlist(mode="randomize", reload_mode="never", "/work/orph-tracks.m3u")
LIQ
    echo "jingles = ${mark}, playlist(mode=\"randomize\", reload_mode=\"never\", \"/work/orph-jingles.m3u\"))"
    cat <<'LIQ'
music = rotate(weights=[1, 2], [jingles, tracks])
jseams = ref(0)
equal_power_crossfade = ref(true)
%include "/work/orph-eqfade.liq"
def t(a, b) =
%include "/work/orph-arming.liq"
%include "/work/orph-eqrule.liq"
  if jingle_in or jingle_out then jseams := jseams() + 1 end
  d = min(source.remaining(a.source), source.remaining(b.source))
  a_fade = d
  b_fade = d
  b_delay = 0.
%include "/work/orph-eqgest.liq"
%include "/work/orph-a.liq"
%include "/work/orph-b.liq"
%include "/work/orph-seam.liq"
  seam
end
music = amplify(override="liq_amplify", 1., music)
music = cross(duration=0.5, persist_override=true, t, music)
output.dummy(fallible=true, music)
clock.assign_new(sync="none", [music])
server.register("jseams", fun (_) -> string(jseams()))
LIQ
  } > "$WORK/orph.liq"
  cat > "$WORK/orph-probe.sh" <<'PROBE'
#!/usr/bin/env bash
# runs INSIDE the liquidsoap container: orph-probe.sh <seconds>
liquidsoap /work/orph.liq > /work/orph.log 2>&1 &
P=$!
q() { exec 3<>/dev/tcp/127.0.0.1/1234; printf '%s\nquit\n' "$1" >&3; timeout 20 cat <&3; exec 3>&-; }
sleep "$1"
q runtime.gc.full_major >/dev/null; sleep 2
D=$(q clock.dump)
echo "ORPHANS_RESULT jingle_seams=$(q jseams | head -1) clocks=$(grep -c 'ticks: ' <<<"$D") orphans=$(grep -c 'source.dynamic.*ticks: 0,' <<<"$D")"
kill $P
PROBE
  # The leak is probabilistic (an unused operator is only left behind some of the
  # time, 1 to 10 clocks per 200 seams measured), so one clean run proves little:
  # run several rounds, each in its own liquidsoap, and fail if ANY round leaks.
  local out n js r total=0 leaked=0
  for r in $(seq 1 "$rounds"); do
    out=$(docker run --rm --cpus 0.5 --user "$(id -u):$(id -g)" -v "$WORK":/work --entrypoint bash "$IMAGE" /work/orph-probe.sh "$secs" 2>&1) || { echo "$out"; return 1; }
    echo "round $r: $(grep ORPHANS_RESULT <<<"$out")"
    n=$(sed -n 's/.*orphans=\([0-9]*\).*/\1/p' <<<"$out" | tail -1)
    js=$(sed -n 's/.*jingle_seams=\([0-9]*\).*/\1/p' <<<"$out" | tail -1)
    [ "${js:-0}" -ge 20 ] || { echo "ORPHANS FAIL — only ${js:-0} jingle seams played in ${secs}s, the check did not exercise the leak"; return 1; }
    total=$((total + js))
    [ "${n:-1}" = 0 ] || leaked=$((leaked + n))
  done
  [ "$leaked" = 0 ] || { echo "ORPHANS FAIL — ${leaked} never-started clock(s) left behind after ${total} jingle seams in ${rounds} rounds (a jingle seam builds an operator it never uses)"; return 1; }
  echo "ORPHANS PASS — ${total} jingle seams over ${rounds} rounds left no orphaned clocks"
}

case "${1:-}" in
  probe)  probe ;;
  orphans) orphans ;;
  render) shift; render "$@" ;;
  loopcheck) loopcheck ;;
  loopgaps) loopgaps ;;
  jingleseam) jingleseam ;;
  jingledry) jingledry ;;
  eqpower) eqpower ;;
  ampgain) ampgain ;;
  sweepstep) sweepstep ;;
  duckdepth) duckdepth ;;
  sfxlevel) sfxlevel ;;
  xdur)   xdur ;;
  gestures) gestures ;;
  xchain) xchain ;;
  *) echo "usage: $0 probe | render <a-audio> <b-audio> [dry|sweep|washout|both|blend|dissolve|chop|loop|all] | loopcheck | loopgaps | jingleseam | jingledry | eqpower | ampgain | sweepstep | duckdepth | sfxlevel | gestures | orphans | xdur | xchain"; exit 2 ;;
esac
