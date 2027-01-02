# SUB/WAVE — Liquidsoap broadcast script
# Plays track URIs the controller drops into next.txt, crossfades them, ducks
# the DJ voice over them, and falls back to an autonomous playlist.

settings.log.level := 3
settings.log.file := true
settings.log.file.path := "/var/log/liquidsoap/radio.log"

# Telnet server — the controller's only channel into the mixer (restart, skip,
# stream/idle gates). Container-private network only; not exposed to the host.
settings.server.telnet := true
settings.server.telnet.bind_addr := "0.0.0.0"
settings.server.telnet.port := 1234

# Active station's state dir, exported as SUBWAVE_STATE_DIR by the container
# entrypoint (docker/broadcast-entrypoint.sh / the AIO supervisor).
state_dir = environment.get(default="/var/sub-wave", "SUBWAVE_STATE_DIR")

# Scratch dirs for the atomic marker writes below (#1240). Without a temp_dir on
# the state fs, file.write(atomic=true) stages under $TMPDIR (container overlay)
# while the state dir is a bind mount, so the rename is cross-device and the
# stdlib silently degrades to a NON-atomic copy. ONE DIR PER WRITER: the stdlib
# always names the temp file `atomic.write` inside the dir it is given.
# Returns null on failure (file.mkdir does NOT raise) so a bad temp_dir restores
# the old $TMPDIR behaviour instead of raising inside on_metadata.
def ensure_tmp_dir(p) =
  file.mkdir(parents=true, p)
  probe = path.concat(p, "probe")
  try
    file.write(data="x", probe)
    file.remove(probe)
    p
  catch err do
    log(
      label="subwave",
      "temp dir #{p} unusable (#{err}); atomic marker writes fall back to $TMPDIR"
    )
    null
  end
end

np_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/now-playing")
stream_clock_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/stream-clock")
jingle_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/jingle")
bed_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/bed")
pause_talk_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/pause-talk")
pause_voice_accept_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/pause-voice-accept")
pause_voice_start_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/pause-voice-start")
starve_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/starve")
# One per voice channel, not one for both: they write the SAME marker file, so a
# shared dir tears when a heavy-duck segment and a talk-over link land together.
voice_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/voice")
intro_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/intro")
jingle_overlay_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/jingle-overlay")
mic_hold_tmp_dir = ensure_tmp_dir("#{state_dir}/tmp/mic-hold")

# MUSIC STARVE GUARD (#1300 bug 7) — the latch only; its tick is registered far
# below, after idle_mode exists. Declared here because the jingles gate reads it
# from a thunk (same lazy-thunk pattern as bed_on_air).
music_starved = ref(false)
idle_mode = ref(false)
stream_on = ref(false)

# The programme is frozen: idle-paused, or off air (IDLE GATE and OUTPUT,
# below). A skip then lands on the gate's silence and never reaches the frozen
# track, so `skip` and `fade_out` answer PAUSED instead of an OK that did
# nothing.
def programme_paused() =
  idle_mode() or not stream_on()
end

overlay_music_timestamp = ref(0)

# Live safety gates shared by on-demand jingles and the automatic rotate.
# Declared before the queue sources; on_meta and voice_marker update them.
#
# True from a bed's first metadata until the next real song's (both set in
# on_meta). The rotate counts every music-chain track and a bed IS a track, so
# without this gate a stinger lands BETWEEN the bed and the song it ramps into.
bed_on_air = ref(false)

# A pause-talk break is a silent item on the music timeline followed by speech
# on voice_queue. Keep jingles unavailable across BOTH halves; voice_until then
# carries the gate from the first spoken sample through its tail.
pause_talk_on_air = ref(false)

# LIVE MIC (S20) — a DJ live between tracks. The controller queues a silent
# `subwave_kind="mic-hold"` item as long as the mic's limit, the same shape as
# a pause-talk silence, and the DJ's voice joins from input.harbor (below) as
# its own duck layer. Closing the mic skips the hold (`mic_hold_end`), so the
# next track starts; a hold nobody ends runs out on its own, so a controller
# that dies leaves at most one limit of silence. Jingles stay off for the hold.
mic_hold_on_air = ref(false)
mic_hold_id = ref("")
# A hold cancelled where `mic_hold_cancel` could not reach it: its next.txt
# write not yet polled (the controller's write returns before poll_queue takes
# it, up to a second), or taken as the next source and out of dj_queue's
# visible list. Its id is remembered and `on_meta` skips the hold as it airs,
# so a disarmed mic costs a short gap, never a whole limit of silence
# (scripts/liquidsoap-mic-hold.py). Kept to the last few ids.
mic_hold_cancelled = ref([])
# The skip that ends a cancelled hold, and the id it is for. on_meta clears the
# id on every new item, so a delayed skip never cuts the track after the hold.
mic_hold_skip_id = ref("")
mic_hold_skip = ref(fun () -> ())

# TALK-OVER (S20 stage two, #2684): the live mic over a playing track, with no
# hold. The controller opens it with `mic_over_open <p> <seconds>` BEFORE it
# connects the harbor, so the mic layer's duck (smooth_add_track reads `p` as
# the layer comes in) leaves p of the music up, and closes it with
# `mic_over_close` after the harbor drops. Jingles stay off while it is open,
# as they do for a hold. A deadline, not a flag: a controller that dies with
# the mic open loses the relay (the voice stops with it), and the jingle gates
# reopen by themselves at the mic's limit, never latched shut.
mic_over_until = ref(0.)
mic_over_duck = ref(0.22)
def mic_over_on_air() =
  time() < mic_over_until()
end

# Voice-on-air DEADLINE for the jingle gates, keeping the rotate from handing a
# stinger to the music chain while a DJ clip is on air (#997 covered only the
# other direction). Must stay a deadline, not a boolean:
# source.is_ready(voice_queue) latches true forever after the first push on a
# request.queue (measured: still true 24s after a 6.4s clip finished, queue
# empty), which would starve the rotate permanently.
voice_until = ref(0.)

# True from a manual (on-demand) jingle's first metadata until the next
# music-chain track resets it in on_meta. Keeps the automatic rotate from
# stacking a stinger on top of an announcement an operator fired by hand.
jingle_now_on_air = ref(false)

# RUNTIME SETTINGS — one text file per value, written by the controller via
# settings.update() and read ONCE at startup: a change needs a mixer restart.
# Missing/garbage keeps the default, so an upgrade is byte-identical.

jingle_ratio = ref(30)
crossfade_duration = ref(10.0)
# Plain song-to-song crossfade curve (EQUAL-POWER CROSSFADE below): false =
# linear, the curve every station had before the setting existed.
equal_power_crossfade = ref(false)
# smooth_add's `p` on the two ducking layers (see the DUCKING block below).
duck_voice = ref(0.22)
duck_intro = ref(0.30)
archive_enabled = ref(false)
archive_bitrate = ref(128)
opus_enabled = ref(false)
opus_bitrate = ref(96)
flac_enabled = ref(false)
flac_titles = ref(true)
aac_enabled = ref(false)
aac_bitrate = ref(192)
stream_bitrate = ref(192)
station_name = ref("SUB/WAVE")

# DJ TRANSITION EFFECTS (sweep / washout / dissolve / chop / exit loop) — built
# per-branch inside dj_transition below.
# Every envelope is a closure over source.elapsed() on its own branch, so it
# holds in AUDIO time under any clock (wall-clock envelopes drift).
#
# Engine constraints, all measured — do not "simplify" past them:
#   * v2.4.6 is the MINIMUM runtime; 2.4.4's O(n) clock scan pegs a core on
#     every effect transition, and 2.4.5 drops a partial frame after every
#     `cross` (see Dockerfile.broadcast).
#   * comb, NOT echo: native `echo` (incl. ping_pong) type-checks then passes
#     audio through bit-for-bit on 2.2.5 and 2.4.4.
#   * filter.rc, NOT the SVF `filter` (unstable near sr/4, collapses to
#     near-silence — hence the 9 kHz cap on every "open" cutoff) and NOT
#     iir_filter/HPF ("Early computation of source content-type" crash).
#     Re-run scripts/fx-render-test.sh before adding any other operator class
#     inside the cross callback.

if file.exists("#{state_dir}/liquidsoap_jingle_ratio.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_jingle_ratio.txt"))
  v = int_of_string(default=30, raw)
  # 0 is a valid value: jingles OFF (#997).
  if v >= 0 then jingle_ratio := v end
end

if file.exists("#{state_dir}/liquidsoap_crossfade.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_crossfade.txt"))
  v = float_of_string(default=10.0, raw)
  if v >= 0.0 then crossfade_duration := v end
end

# Only an explicit "true" switches the curve: absent or garbage stays linear.
if file.exists("#{state_dir}/liquidsoap_equal_power_crossfade.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_equal_power_crossfade.txt"))
  equal_power_crossfade := (raw == "true")
end
crossfade_curve_name = if equal_power_crossfade() then "equal-power" else "linear" end
log(label="crossfade", "plain crossfade curve: #{crossfade_curve_name}")

# DJ Hot Mix tempo stretch (HOT MIX SEAMS, below). Only a file saying "true"
# builds it (the Hot Mix seam planner writes it while a show has Hot Mix on);
# absent or anything else builds no stretch, so a station without it streams
# exactly what it did before.
hot_mix_stretch = ref(false)
if file.exists("#{state_dir}/liquidsoap_hotmix.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_hotmix.txt"))
  hot_mix_stretch := (raw == "true")
end
hot_mix_stretch_name = if hot_mix_stretch() then "built" else "off" end
log(label="hotmix", "tempo stretch: #{hot_mix_stretch_name}")

# Duck depths. `p` is the fraction of the music LEFT UP under a voice channel:
# range [0, 1], smaller is deeper, 1.0 no duck, 0.0 a full mute under the voice.
# Out-of-range is refused, not clamped — the controller already bounds it on save
# and load, so a bad file here is a hand-edit.
if file.exists("#{state_dir}/liquidsoap_duck_voice.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_duck_voice.txt"))
  v = float_of_string(default=0.22, raw)
  if v >= 0.0 and v <= 1.0 then duck_voice := v end
end

if file.exists("#{state_dir}/liquidsoap_duck_intro.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_duck_intro.txt"))
  v = float_of_string(default=0.30, raw)
  if v >= 0.0 and v <= 1.0 then duck_intro := v end
end

if file.exists("#{state_dir}/liquidsoap_archive_enabled.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_archive_enabled.txt"))
  archive_enabled := (raw == "true")
end

if file.exists("#{state_dir}/liquidsoap_archive_bitrate.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_archive_bitrate.txt"))
  v = int_of_string(default=128, raw)
  if v > 0 then archive_bitrate := v end
end

# The bitrates that size the mounts' Icecast bursts. The broadcast supervisor
# reads each one once, renders <burst-size> from it and hands the same value
# here (SUBWAVE_*_BITRATE, #2143), so a save landing between that render and
# this read cannot size a burst for one encoder and build another. Without the
# handoff (run by hand, or under an older supervisor) the file is read as before.
def burst_bitrate(env_name, file_name, fallback) =
  handed = int_of_string(default=0, environment.get(default="", env_name))
  if handed > 0 then
    handed
  elsif file.exists("#{state_dir}/#{file_name}") then
    v = int_of_string(default=fallback, string.trim(file.contents("#{state_dir}/#{file_name}")))
    if v > 0 then v else fallback end
  else
    fallback
  end
end

stream_bitrate := burst_bitrate("SUBWAVE_STREAM_BITRATE", "liquidsoap_stream_bitrate.txt", 192)

# Opt IN to the Ogg-Opus mount (costs a continuous encoder + a 44.1->48k
# resample). Only Blink clients ever select it (web/hooks/usePlayer.ts).
if file.exists("#{state_dir}/liquidsoap_opus_enabled.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_opus_enabled.txt"))
  opus_enabled := (raw == "true")
end

opus_bitrate := burst_bitrate("SUBWAVE_OPUS_BITRATE", "liquidsoap_opus_bitrate.txt", 96)

# Opt IN to the live mic (S20): builds input.harbor on MIC_PORT, inside the
# station's network only (no compose file publishes it), with the password the
# controller writes. Off, or with no password, nothing listens.
MIC_PORT = 7703
mic_enabled = ref(false)
mic_password = ref("")
if file.exists("#{state_dir}/liquidsoap_mic_enabled.txt") then
  mic_enabled := (string.trim(file.contents("#{state_dir}/liquidsoap_mic_enabled.txt")) == "true")
end
if file.exists("#{state_dir}/liquidsoap_mic_password.txt") then
  mic_password := string.trim(file.contents("#{state_dir}/liquidsoap_mic_password.txt"))
end
if mic_enabled() and string.length(mic_password()) < 16 then
  log("live mic: enabled but no password file, so it stays off")
  mic_enabled := false
end

# Opt IN to the AAC-LC mount — for external players that decode AAC but not
# Opus. No resample.
if file.exists("#{state_dir}/liquidsoap_aac_enabled.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_aac_enabled.txt"))
  aac_enabled := (raw == "true")
end

aac_bitrate := burst_bitrate("SUBWAVE_AAC_BITRATE", "liquidsoap_aac_bitrate.txt", 192)

# Opt IN to the Ogg-FLAC mount — a lossless capture of the PROCESSED bus at the
# source 44.1 kHz. ~800-900 kbps, hence off by default; external players only.
if file.exists("#{state_dir}/liquidsoap_flac_enabled.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_flac_enabled.txt"))
  flac_enabled := (raw == "true")
end

# Song titles inside /stream.flac. ON unless the file says "false": see the
# output for what each choice costs.
if file.exists("#{state_dir}/liquidsoap_flac_titles.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_flac_titles.txt"))
  flac_titles := (raw != "false")
end

if file.exists("#{state_dir}/liquidsoap_station_name.txt") then
  raw = string.trim(file.contents("#{state_dir}/liquidsoap_station_name.txt"))
  if raw != "" then station_name := raw end
end

log("settings loaded: jingle_ratio=#{jingle_ratio()} crossfade_duration=#{crossfade_duration()} duck_voice=#{duck_voice()} duck_intro=#{duck_intro()} archive_enabled=#{archive_enabled()} archive_bitrate=#{archive_bitrate()} stream_bitrate=#{stream_bitrate()} opus_enabled=#{opus_enabled()} opus_bitrate=#{opus_bitrate()} flac_enabled=#{flac_enabled()} flac_titles=#{flac_titles()} aac_enabled=#{aac_enabled()} aac_bitrate=#{aac_bitrate()} ogg_metadata=native station_name=#{station_name()}")

# subhttp:<full-url> — whole-file download via curl (http.get.stream returns
# spurious 522s on the Cloudflare-fronted Navidrome origin).
#
# INVARIANT (#1405): curl exiting 0 is NOT proof of audio. Subsonic carries its
# error code INSIDE the body, so Navidrome answers a missing file with HTTP 200
# and a JSON/XML blob that `--fail` cannot see. The CONTENT TYPE is what
# identifies it, so refuse json/xml/text bodies, sub-4 KiB files and non-2xx.

# Below this a "track" cannot be audio worth airing: a Subsonic error body is a
# few hundred bytes, 4 KiB of MP3 is about a quarter of a second. Backstop for an
# origin that errors with no usable content type.
subhttp_min_bytes = 4096

# Match resolver evidence to both the handoff nonce and the file that will
# play. Bound the list even when a resolved request is cancelled before play.
subhttp_grid_proofs = ref([])
no_grid = {kind="", seconds=0., interval=0., beat_before_end=0.}

def verified_grid(m, fname) =
  probe = m["subwave_grid_probe"]
  if probe == "" then
    no_grid
  else
    list.assoc(default=no_grid, "#{probe}:#{fname}", subhttp_grid_proofs())
  end
end

def verified_grid_cross(m) =
  grid = verified_grid(m, m["filename"])
  if grid.kind == "" or grid.kind == "loop" then grid.seconds else 0. end
end

# This runs during request resolution, after subhttp has verified the bytes
# and before the decoder applies its cue. Unmatched requests keep their cue.
decoder.metadata.add(priority=100, "subwave_grid_exit", fun (~metadata, fname) -> begin
  grid = verified_grid(metadata, fname)
  limit = float_of_string(default=0., metadata["liq_cue_out"])
  if grid.kind == "exit" and limit == grid.interval and grid.seconds > 0.
    and grid.seconds < limit and limit - grid.seconds <= 0.500001 then
    probe = metadata["subwave_grid_probe"]
    log(label="protocol.subhttp", level=2, "whole-track grid applied: probe=#{probe} kind=exit cue_out=#{grid.seconds}s (was #{limit}s)")
    [("liq_cue_out", string(grid.seconds))]
  else
    []
  end
end)

# Per-handoff completion outcomes consumed by the controller over telnet. The
# probe token rides in a URL fragment (never sent to the origin), so a stale
# result for the same song id cannot satisfy a later push. Entries are removed
# when read.
subhttp_probe_outcomes = ref([])

def subhttp_probe_id(uri) =
  matches = string.extract(pattern="#subwave_probe=([^&#]+)", uri)
  list.assoc(default="", 1, matches)
end

def remember_subhttp_outcome(uri, outcome) =
  probe_id = subhttp_probe_id(uri)
  if probe_id != "" then
    kept = list.filter(fun(p) -> fst(p) != probe_id, subhttp_probe_outcomes())
    subhttp_probe_outcomes.set([(probe_id, outcome), ...kept])
  end
end

def take_subhttp_outcome(probe_id) =
  matches = list.filter(fun(p) -> fst(p) == probe_id, subhttp_probe_outcomes())
  if list.length(matches) == 0 then
    "pending"
  else
    subhttp_probe_outcomes.set(
      list.filter(fun(p) -> fst(p) != probe_id, subhttp_probe_outcomes())
    )
    snd(list.hd(matches))
  end
end

# Stream URLs carry Subsonic u/t/s query credentials. Keep operator-facing
# context without persisting replayable auth material or the internal probe id.
def redact_subhttp_uri(uri) =
  no_query = string.replace(pattern="\\?[^#]*", fun(_) -> "?[redacted]", uri)
  string.replace(pattern="#.*$", fun(_) -> "", no_query)
end

# Check the actual audio the request will open, within its existing deadline.
# An unverified proposal leaves the timing in the request annotations in charge.
def remember_subhttp_grid(uri, outfile, size, maxtime) =
  fields = string.extract(pattern="#subwave_probe=([a-f0-9]{16})&subwave_grid=([a-f0-9]{64}):([0-9]+):([0-9]+\\.[0-9]{3})(?::(loop|chop|washout|exit):([0-9]+(?:\\.[0-9]+)?)(?::([0-9]+\\.[0-9]{3}))?)?$", uri)
  probe = subhttp_probe_id(uri)
  supplied_probe = list.assoc(default="", 1, fields)
  expected = list.assoc(default="", 2, fields)
  budget = min(0.25, maxtime - time() - 0.1)
  # Every streamed handoff carries a probe id, but only one the controller
  # proposed grid timing for carries a subwave_grid fragment: a handoff
  # without one has nothing to prove and logs nothing.
  if probe != "" and string.match(pattern="[#&]subwave_grid=", uri) then
    if supplied_probe == "" or supplied_probe != probe or expected == "" then
      log(label="protocol.subhttp", level=2, "whole-track grid proof miss: malformed handoff metadata")
    elsif string(size) != list.assoc(default="", 3, fields) then
      log(label="protocol.subhttp", level=2, "whole-track grid proof miss: downloaded size changed")
    elsif budget <= 0. then
      log(label="protocol.subhttp", level=2, "whole-track grid proof skipped: no hash-check time remained")
    else
      ret = process.run(timeout=budget, "timeout --signal=KILL #{budget}s sha256sum -- #{process.quote(outfile)}")
      digest = list.hd(default="", string.split(separator=" ", ret.stdout))
      if ret.status == "exit" and ret.status.code == 0 and digest == expected then
        grid = {
          seconds=float_of_string(default=0., list.assoc(default="", 4, fields)),
          kind=list.assoc(default="", 5, fields),
          interval=float_of_string(default=0., list.assoc(default="", 6, fields)),
          beat_before_end=float_of_string(default=0., list.assoc(default="", 7, fields))
        }
        subhttp_grid_proofs := [("#{probe}:#{outfile}", grid), ...list.slice(length=127, subhttp_grid_proofs())]
        kind_name = if grid.kind == "" then "cross" else grid.kind end
        log(label="protocol.subhttp", level=2, "whole-track grid proof verified: probe=#{probe} kind=#{kind_name} seconds=#{grid.seconds}")
      elsif ret.status != "exit" then
        log(label="protocol.subhttp", level=2, "whole-track grid proof timed out: status=#{ret.status}")
      elsif ret.status.code != 0 then
        log(label="protocol.subhttp", level=2, "whole-track grid proof failed: hash command exited #{ret.status.code}")
      else
        log(label="protocol.subhttp", level=2, "whole-track grid proof miss: downloaded audio hash changed")
      end
    end
  end
end

def proto_subhttp(~rlog, ~maxtime, arg) =
  ignore(rlog)
  uri = arg
  raw_timeout = int_of_float(maxtime - time())
  timeout = if raw_timeout < 5 then 5 else raw_timeout end
  ext =
    if string.contains(substring=".mp3", arg) then ".mp3"
    elsif string.contains(substring=".ogg", arg) then ".ogg"
    elsif string.contains(substring=".flac", arg) then ".flac"
    else ".mp3" end
  outfile = file.temp("liq-curl-", ext)
  # `-w` reports the FINAL response (after -L), status first so the content type
  # — which may itself contain a space, e.g. `application/json; charset=utf-8` —
  # can keep the rest of the line.
  cmd = "curl -sS -L --fail --max-time #{timeout} -w '%{http_code} %{content_type}' -o #{process.quote(outfile)} #{process.quote(uri)}"
  ret = process.run(timeout=float_of_int(timeout), cmd)
  info = string.trim(ret.stdout)
  http_code = list.hd(default="", string.split(separator=" ", info))
  ctype = string.case(lower=true, info)
  size = file.size(outfile)
  # An API error body, whatever the status: JSON and XML are the two Subsonic
  # error dialects, and text/* covers a proxy's HTML error page.
  error_body =
    string.contains(substring="json", ctype)
    or string.contains(substring="xml", ctype)
    or string.contains(substring="text/", ctype)
  safe_uri = redact_subhttp_uri(uri)
  safe_stderr = redact_subhttp_uri(ret.stderr)
  if not (ret.status == "exit" and ret.status.code == 0) then
    remember_subhttp_outcome(uri, "failed")
    log(label="protocol.subhttp", level=3, "curl failed for #{safe_uri}: status=#{ret.status} code=#{ret.status.code} http=#{http_code} stderr=#{safe_stderr}")
    file.remove(outfile)
    null
  elsif error_body then
    remember_subhttp_outcome(uri, "failed")
    log(label="protocol.subhttp", level=2, "music source returned an ERROR BODY, not audio, for #{safe_uri} (http=#{http_code}, content-type=#{info}, #{size} bytes) — the track is missing or unreadable at the origin; check the music server's own log")
    file.remove(outfile)
    null
  elsif size < subhttp_min_bytes then
    remember_subhttp_outcome(uri, "failed")
    log(label="protocol.subhttp", level=2, "music source returned only #{size} bytes for #{safe_uri} (http=#{http_code}, content-type=#{info}) — too small to be audio, treating as an error response")
    file.remove(outfile)
    null
  else
    remember_subhttp_grid(uri, outfile, size, maxtime)
    remember_subhttp_outcome(uri, "ready")
    outfile
  end
end

protocol.add(temporary=true, syntax="subhttp:<full url>", doc="Navidrome stream via curl", "subhttp", proto_subhttp)

# HANDOFF FILES. The controller writes one item per file and waits for it to go.
#
# take_handoff(name) builds that file's reader: the item when there is a new one,
# else "". A delete that fails is silent (file.remove neither raises nor
# answers), and on a state mount gone read-only the same item came back on every
# poll, twice a second. So a file still there after its delete is remembered by
# its mtime and contents, and is not taken again until it changes. The mtime
# tells it from the next write landing right behind the delete, which may carry
# the same words.
def take_handoff(name) =
  path = "#{state_dir}/#{name}"
  stuck = ref((0., ""))
  fun () -> begin
    if not file.exists(path) then
      stuck := (0., "")
      ""
    else
      written = file.mtime(path)
      contents = string.trim(file.contents(path))
      file.remove(path)
      again = stuck() == (written, contents)
      # The item is ours from here on, so nothing below may lose it by raising.
      left_behind =
        try
          file.exists(path) and file.mtime(path) == written
        catch _ do
          false
        end
      stuck := if left_behind then (written, contents) else (0., "") end
      if left_behind and not again then
        log(label="subwave", level=2, "could not delete #{path}: this item is taken once, and the controller cannot hand over another until the state folder is writable")
      end
      if again then "" else contents end
    end
  end
end

# Every handoff poll runs inside this: an exception ends a thread.run for good,
# so one failed read (an I/O error, a stale network mount) used to stop that
# channel until the mixer restarted. A failed read leaves the file in place for
# the next poll. Logged once per distinct error, not at the poll rate.
def handoff_poll(name, poll) =
  last_error = ref("")
  fun () -> begin
    try
      poll()
      last_error := ""
    catch err do
      message = "#{err}"
      if message != last_error() then
        last_error := message
        log(label="subwave", level=2, "#{name} poll failed, trying again (#{message})")
      end
    end
  end
end

# QUEUE — poll next.txt every second for one annotated URI or a Stem Beats
# bundle (outgoing source, lead, incoming entry).

dj_queue = request.queue(id="dj_queue")
jingle_now_queue = request.queue(id="jingle_now_queue")

# A prepared Flow is one finite local request, with metadata-only member events.
# All timing below uses the output audio clock, which freezes during idle.
flow_pending_id = ref("")
flow_waiting_uri = ref("")
flow_pending_rid = ref(-1)
flow_pending_at = ref(0.)
flow_entry_clear = ref(true)
flow_last_busy = ref(-10.)
flow_output_id = ref("")
flow_clock = ref(0.)
flow_origin = ref(-1.)
flow_offsets = ref([0.])
flow_before = ref(5.)
flow_after = ref(5.)
flow_trailing_until = ref(-1.)
flow_last_event = ref("")
flow_started_id = ref("")

def flow_fits(clip_sec) =
  if flow_pending_id() != "" then false
  elsif flow_clock() < flow_trailing_until() then false
  elsif flow_origin() < 0. then true
  elsif (idle_mode() or not stream_on()) and not list.for_all(fun(offset) -> flow_clock() >= flow_origin() + offset + flow_after(), flow_offsets()) then false
  else
    list.for_all(fun(offset) ->
      flow_clock() >= flow_origin() + offset + flow_after() + 0.05 or
      (clip_sec > 0. and flow_clock() + clip_sec + 1.2 < flow_origin() + offset - flow_before()),
      flow_offsets())
  end
end

server.register("subflow.status", fun(_) -> json.stringify(compact=true, {
  version=2, pending=flow_pending_id(), playing=flow_output_id()
}))
server.register("subflow.can_air", fun(arg) -> string(flow_fits(float_of_string(default=0., arg))))
server.register("subflow.cancel", fun(occurrence) -> begin
  if occurrence == "" or occurrence != flow_pending_id() then "NOT WAITING"
  elsif flow_waiting_uri() != "" then
    flow_waiting_uri := ""
    flow_pending_id := ""
    "OK"
  else
    rid = flow_pending_rid()
    matches = list.filter(fun(r) -> request.id(r) == rid, dj_queue.queue())
    if rid < 0 or list.length(matches) == 0 then "NOT WAITING"
    else
      list.iter(fun(r) -> dj_queue.remove(r), matches)
      list.iter(fun(r) -> request.destroy(r), matches)
      flow_pending_rid := -1
      flow_pending_id := ""
      "OK"
    end
  end
end)

take_next = take_handoff("next.txt")
def poll_queue() =
  if flow_waiting_uri() != "" then
    if flow_entry_clear() and time() > flow_pending_at() + 0.5 then
      occurrence = flow_pending_id()
      prepared = request.create(flow_waiting_uri())
      resolved = request.resolve(timeout=5., content_type=blank(), prepared)
      # Close the waiting-URI cancellation window before publishing the RID.
      # A cancel during resolve clears the id, so the result is destroyed below.
      if occurrence == flow_pending_id() then flow_waiting_uri := "" end
      if resolved then
        if occurrence != "" and occurrence == flow_pending_id() then
          flow_pending_rid := request.id(prepared)
          ignore(dj_queue.push(prepared))
        else
          request.destroy(prepared)
        end
      else
        request.destroy(prepared)
        log(level=2, "Prepared Flow could not resolve")
        if occurrence == flow_pending_id() then flow_pending_id := "" end
      end
    end
  elsif not file.exists("#{state_dir}/next.txt") then
    ()
  else
    raw = string.trim(file.contents("#{state_dir}/next.txt"))
    occurrence = list.assoc(default="", 1, string.extract(pattern="subwave_flow=\\\"([^\\\"]+)\\\"", raw))
    if occurrence == "" or (not bed_on_air() and not pause_talk_on_air()) then
      contents = take_next()
      if contents != "" then
        if string.match(pattern="^\\[", contents) then
          try
            let json.parse (bundle : [string]) = contents
            if list.length(bundle) == 3 then
              list.iter(fun(uri) -> ignore(dj_queue.push(request.create(uri))), bundle)
            else
              log(level=2, "Invalid Stem Beats handoff bundle")
            end
          catch _ do
            log(level=2, "Could not read the Stem Beats handoff bundle")
          end
        else
          log("Queueing: #{redact_subhttp_uri(contents)}")
          if occurrence != "" then
            flow_pending_rid := -1
            flow_pending_id := occurrence
            flow_pending_at := time()
            flow_waiting_uri := contents
          else
            ignore(dj_queue.push(request.create(contents)))
          end
        end
      end
    end
  end
end
thread.run(every=1.0, handoff_poll("next.txt", poll_queue))

take_jingle_now = take_handoff("jingle-now.txt")
def poll_jingle_now() =
  contents = take_jingle_now()
  if contents != "" then
    log("Queueing on-demand jingle: #{contents}")
    ignore(jingle_now_queue.push(request.create(contents)))
  end
end
thread.run(every=0.5, handoff_poll("jingle-now.txt", poll_jingle_now))

# Measured clip length for a jingle marker, in seconds; 0. means "unmeasured"
# and the controller falls back to its own 15s guess. The controller can only
# parse a RIFF header, and a jingle imported without ffmpeg keeps its original
# container, so only Liquidsoap can answer for an .mp3. request.duration decodes
# a header and RAISES on an unreadable/empty filename, so wrap every call — the
# duration is part of the payload, so a raise would cost the marker entirely.
def jingle_duration(fname) =
  try
    null.get(default=0., request.duration(fname))
  catch err do
    log(label="subwave", "jingle duration unavailable for #{fname} (#{err})")
    0.
  end
end

# Arm the rotate's gate from a manual jingle's own source. The marker is written
# where every jingle goes on air instead (JINGLE MARKER, below the
# music_with_jingle_now switch): like any request source, this queue starts the
# next queued press in the frame that ends the current one, before the switch
# has chosen it.
jingle_now_queue.on_metadata(synchronous=false, fun (_) -> jingle_now_on_air := true)

# AUTONOMOUS FALLBACK — the controller maintains auto.m3u with mood-appropriate
# tracks and sends `auto.reload` after every write (scheduler.ts).
#
# A playlist keeps the track it will play next as its `current` request, apart
# from its queue, and reload() empties only the queue (stdlib playlist.liq). So
# while a DJ pick is on air the playlist already holds its next track: after an
# idle pause that resumes into another show, a reload left that old-show track
# to air first. The fallback's slot is therefore a source.dynamic: when the
# playlist is not the one on air, `auto.reload` commits a fresh instance, which
# drops whatever the old one prepared; when it is on air, a plain reload, and the
# controller's skip ends the track. `OK` means the old fallback is gone.
#
# The instances do not watch auto.m3u themselves: radio.liq watches it once
# (below) and reloads only contents no reload has read yet. The controller's
# write is followed by `auto.reload` at once, and a playlist's own watch would
# reload that same write again 0.5s later, emptying the queue `auto.ready` had
# just reported, so a resume skip landing then aired the emergency loop. Pinned
# by scripts/liquidsoap-resume-fallback.py. register_server_commands=false:
# every instance would register auto.skip/auto.next/auto.uri again (nothing
# calls them); radio.liq registers auto.reload and auto.ready below.
auto_m3u = "#{state_dir}/auto.m3u"

# Reload generations (#2213). A reload in place empties the playlist's queue,
# but a request its `next()` is still resolving (a subhttp: download takes
# seconds) is appended after the reload returns: on the stock 2.4.6 playlist the
# old file's track then airs next on the coast, after any number of DJ picks in
# between, unless an off-air reload replaces the instance first. So every
# reload bumps `auto_generation`, and `check_next` (asked before the resolve)
# stamps each request with the generation it was chosen under. A request whose
# stamp is older than the current generation came from a file the controller
# has since replaced. Residual: a `next()` that read the old file a moment
# before the bump and reached `check_next` after it carries the new stamp.
auto_generation = ref(0)
# [(request id, generation)], newest first. Bounded: the queue holds a request
# or two, so only the newest stamps are ever asked about.
auto_request_generations = ref([])
def stamp_auto_request(r) =
  auto_request_generations := list.prefix(32, [(request.id(r), auto_generation()), ...auto_request_generations()])
  true
end
# An unstamped request counts as current: drop only what is proven stale.
def auto_request_stale(r) =
  list.assoc(default=auto_generation(), request.id(r), auto_request_generations()) < auto_generation()
end

def make_auto_playlist() =
  playlist(
    id="auto",
    register_server_commands=false,
    reload_mode="never",
    mode="randomize",
    check_next=stamp_auto_request,
    auto_m3u
  )
end
auto_playlist = ref(make_auto_playlist())
pending_auto_playlist = ref(null)
# self_sync=false: a playlist never drives its own clock, and cross() below
# refuses a source that may.
auto_slot = source.dynamic(
  id="auto_slot",
  self_sync=false,
  init=auto_playlist(),
  # The clock thread calls this, while only the server thread below stores a
  # source; clearing only what was taken never drops one stored meanwhile.
  fun () -> begin
    next = pending_auto_playlist()
    if null.defined(next) then pending_auto_playlist := null end
    next
  end
)

# Whether the track on air is the playlist's own. Any other track (a DJ pick,
# a request, a jingle below) means the playlist has moved its next track into
# its current request. A frozen (idle-paused) track keeps the value, which is
# what a resume asks about.
auto_on_air = ref(false)
dj_queue.on_track(synchronous=true, fun (_) -> auto_on_air := false)
auto_slot.on_track(synchronous=true, fun (_) -> auto_on_air := true)

# What the last reload read from auto.m3u. The watch below skips a write this
# already holds; `auto.reload` always reloads.
def read_auto_m3u() =
  try
    file.contents(auto_m3u)
  catch err do
    log(label="subwave", "auto.m3u unreadable (#{err})")
    ""
  end
end
auto_m3u_loaded = ref(read_auto_m3u())

# Drops a stale request (#2213) once a current one is queued behind it, for as
# long after an in-place reload as a resolve that was in flight can still land
# (`settings.request.timeout`, plus a margin). Never drops the last request it
# has: with nothing current resolved, the stale track airs rather than dead air,
# so the starve guard sees exactly what it saw before. The playlist will not
# fetch while the stale request fills its queue (`fetch()` is a no-op at the
# prefetch depth, measured on 2.4.6), so once per generation one entry of the
# file just loaded is resolved and added beside it, on a slow thread; if that
# fails, the stale request stays. Same read/set/destroy order as the stdlib's
# own reload, and never the request on air. Never raises: it runs in thread.run.
auto_purge_fetched = ref(-1)
def add_current_auto_request(p) =
  try
    entries = list.filter(fun (l) -> l != "" and not string.contains(prefix="#", l),
      list.map(string.trim, string.split(separator="\n", auto_m3u_loaded())))
    if list.length(entries) > 0 then
      uri = list.nth(entries, random.int(min=0, max=list.length(entries)))
      # Stamped like the playlist's own requests: a reload that lands while
      # this resolves makes it stale too, or it would air from a replaced file.
      r = request.create(uri)
      ignore(stamp_auto_request(r))
      if not p.add(r) then
        log(label="subwave", "auto: could not resolve #{redact_subhttp_uri(uri)} to replace a stale request; the stale one stays (#2213)")
      end
    end
  catch err do
    log(label="subwave", "auto: adding a current request failed (#{err})")
  end
end
def purge_stale_auto() =
  try
    p = auto_playlist()
    q = p.queue()
    stale = list.filter(auto_request_stale, q)
    current = list.filter(fun (r) -> not auto_request_stale(r), q)
    if list.length(stale) > 0 then
      if list.length(current) > 0 then
        p.set_queue(current)
        on_air_rid = null.get(default=-1, null.map(request.id, p.current()))
        list.iter(fun (r) -> begin
          log(label="subwave", "auto: dropped #{redact_subhttp_uri(request.uri(r))}, resolved from a fallback a reload replaced (#2213)")
          if on_air_rid != request.id(r) then request.destroy(r) end
        end, stale)
      elsif auto_purge_fetched() != auto_generation() then
        auto_purge_fetched := auto_generation()
        thread.run(fast=false, fun () -> add_current_auto_request(p))
      end
    end
  catch err do
    log(label="subwave", "auto: stale-request purge failed (#{err})")
  end
end

# Every in-place reload: bump the generation first, so the reload's own fetch
# is stamped current, then watch for a request the old file still had in flight.
# One watcher per reload; a later reload's watcher takes over from it.
def reload_auto_in_place() =
  auto_generation := auto_generation() + 1
  generation = auto_generation()
  auto_playlist().reload()
  until = time() + settings.request.timeout() + 5.
  thread.run.recurrent(delay=0.25, fun () -> begin
    if auto_generation() == generation and time() < until then
      purge_stale_auto()
      0.25
    else
      -1.
    end
  end)
end

server.register(
  namespace="auto",
  "reload",
  description="Reload auto.m3u; off air, a fresh playlist replaces the one holding a prepared track",
  usage="reload",
  fun (_) -> begin
    auto_m3u_loaded := read_auto_m3u()
    if auto_on_air() then
      reload_auto_in_place()
    else
      fresh = make_auto_playlist()
      auto_playlist := fresh
      # The prepared source carries the activation the slot releases when it
      # replaces it, which shuts the old instance and its request down.
      pending_auto_playlist := auto_slot.prepare(fresh)
      # Commit now: the slot only takes a prepared source when asked whether it
      # is ready, and while DJ picks air nothing asks, sometimes for hours. A
      # later reload would then reload the pending instance in place, keeping
      # the track it had prepared.
      ignore(auto_slot.is_ready())
    end
    "OK"
  end
)

# Whether the fallback has a track ready to air: a fresh instance fetches its
# first track after auto.reload, and the controller waits for it before a resume
# skip, or the skip would air the emergency loop until it arrives. Reloaded in
# place (on air), the playlist is ready only for the track it is playing: wait
# for the next one in its queue (queued requests are resolved), and only one
# chosen from the file just loaded: a stale request (#2213) is not the new show.
server.register(
  namespace="auto",
  "ready",
  description="Report whether the fallback has a track ready: ready / pending",
  usage="ready",
  fun (_) -> begin
    ready = if auto_on_air() then list.exists(fun (r) -> not auto_request_stale(r), auto_playlist().queue()) else auto_slot.is_ready() end
    ready ? "ready" : "pending"
  end
)

# The backup for a write whose `auto.reload` never arrived: reload the playlist
# in place, as a playlist's own watch would (an off-air one keeps the track it
# prepared until the next `auto.reload`). Settled like the stdlib's watch, so a
# writer that truncates first is read once it is done. Only the server thread
# replaces the instance; this thread never stores one. Never raises: it runs
# in thread.run.
auto_watch_scheduled = ref(false)
def auto_m3u_changed() =
  if
    not auto_watch_scheduled()
  then
    auto_watch_scheduled := true
    thread.run(
      delay=0.5,
      fun () ->
        begin
          auto_watch_scheduled := false
          contents = read_auto_m3u()
          if
            contents != auto_m3u_loaded()
          then
            auto_m3u_loaded := contents
            try
              reload_auto_in_place()
            catch err do
              log(label="subwave", "auto.m3u watch reload failed (#{err})")
            end
          end
        end
    )
  end
end
try
  if file.exists(auto_m3u) then ignore(file.watch(auto_m3u, auto_m3u_changed)) end
catch err do
  log(label="subwave", "auto.m3u is not watched (#{err}); only auto.reload re-reads it")
end

# MAIN MUSIC SOURCE — queue takes priority, falls back to autonomous.
music = fallback(
  id="music",
  track_sensitive=true,
  [dj_queue, auto_slot]
)

# Insert member metadata without creating internal track marks. The request's
# own start/end remain intact for the ordinary outer crossfades and jingles.
flow_input = music
flow_metadata = ref([])
flow_member = ref(0)
flow_input.on_metadata(synchronous=true, fun(m) -> begin
  previous = flow_metadata()
  if m["subwave_flow"] != previous["subwave_flow"] or m["subwave_flow"] == "" then
    flow_metadata := m
    flow_member := 0
  end
end)
music = insert_metadata(flow_input)
flow_input.on_frame(synchronous=true, fun() -> begin
  m = flow_metadata()
  index = flow_member() + 1
  count = int_of_string(default=0, m["subwave_flow_count"])
  offset = float_of_string(default=1e12, m["subwave_flow_#{index}_offset"])
  if m["subwave_flow"] != "" and index < count and source.elapsed(flow_input) >= offset then
    flow_member := index
    music.insert_metadata(new_track=false, list.append([
      ("title", m["subwave_flow_#{index}_title"]),
      ("artist", m["subwave_flow_#{index}_artist"]),
      ("album", m["subwave_flow_#{index}_album"]),
      ("subsonic_id", m["subwave_flow_#{index}_id"]),
      ("subwave_flow", m["subwave_flow"]),
      ("subwave_flow_index", "#{index}")
    ], list.filter(fun(pair) -> not list.mem(fst(pair), ["title", "artist", "album", "subsonic_id", "subwave_flow_index", "subwave_flow"]), m)))
  end
end)

# HARD TRACK-LENGTH CAP (#447) — the controller stamps liq_cue_out on autonomous
# picks and auto.m3u entries when a max-track-length is set; listener requests
# are deliberately UN-stamped. On 2.4.x liq_cue_in/liq_cue_out are applied at
# request resolution, so every source here is already cut: `cue_cut` was
# removed upstream in 2.2.4 and is now a no-op that only logs a deprecation.
# liq_cue_in lands on the next codec-frame boundary at or after the cue, not
# on the cue itself (CLIP SEAM ALIGNMENT, CUE-IN LANDING below).

# CROSSFADE TRANSITION — equal-amplitude blend across the full cross window.
#
# INVARIANT: fade.out/fade.in span the ENTIRE cross() buffer so the tracks curve
# past each other at ~-6 dB midpoint and sum to ~unity. A shorter fade leaves the
# outgoing at full level while the incoming ramps: +6 dB, audible doubling. To
# vary the blend, vary the cross BUFFER, never the fade inside it. Two measured
# exceptions in dj_transition: the chop's incoming fade (the outgoing is already
# gone), and a stem-blend clip seam, where both sides fade over the cue lead
# inside a slightly longer buffer (CLIP SEAM ALIGNMENT). The delayed side is
# silent until it enters, so both fades share one window and the +6 dB hazard
# can't arise. A Hot Mix seam is aligned the same way (HOT MIX SEAM), and its
# safe out enters at full on the outgoing bar line (HOT MIX SAFE OUT).
#
# Low-level `cross`, NOT the `crossfade` wrapper: crossfade(smart=false) routes
# through its internal simple_transition and ignores a custom callback. `a`/`b`
# are records with .source/.metadata/.db_level.
#
# CROSS STAMPS — the controller stamps a baseline liq_cross_duration per track,
# meaning "how long the transition OUT of this track lasts". `cross` needs it
# twice: as the END duration of this track and as the START duration of the
# next one. This rewrite runs on the source feeding `cross`, so it sees tracks
# in the order cross pulls them, and it emits both explicitly:
#   liq_cross_end_duration   = this track's own stamp (station crossfade if the
#                              track carries none — a jingle, a cold-boot auto
#                              pick — instead of inheriting the last one)
#   liq_cross_start_duration = the PREVIOUS track's end value
# A replayed metadata chunk must not advance the chain. The request's `rid`
# distinguishes new airings of the same local file, including repeated jingles;
# fallback metadata replay keeps that request ID and reuses its stamps.
cross_prev_end = ref(crossfade_duration())
# CLIP SEAM SLACK — a stem-blend clip seam (`liq_clip_lead` stamped on the
# outgoing track and on the clip) buffers this much MORE than its cue lead.
# `cross` buffers whole frames, so the buffer it reports can land a frame
# (20ms on 2.4.5: 0.28s measured for a 0.3s stamp) short of the stamp, while
# the controller's cues assume the overlap is exactly the lead. With the slack
# the buffer always covers the lead, and dj_transition delays the incoming
# side by the excess (CLIP SEAM ALIGNMENT). Five frames of margin.
clip_seam_slack = 0.1

# A Hot Mix seam's outgoing track whose own cue-in landed LATE ends that much
# later in its file (cue_out counts from where the cue-in was asked), so the
# incoming side must start that much earlier against the buffer, in output
# seconds at its closing tempo. The slack alone (0.1 s) also has to cover the
# incoming side landing early: a FLAC outgoing 80-95 ms late plus an MP3
# incoming 14-25 ms early overran it, and those seams fell back to a plain
# crossfade (measured on air). This much more is buffered on top.
def mix_out_late_room(m) =
  late = float_of_string(default=0., m["liq_mix_out_late"])
  q = float_of_string(default=1., m["liq_mix_end_tempo"])
  q = if q < 0.85 or q > 1.15 then 1. else q end
  if late > 0. and late < 0.15 then late / q else 0. end
end
cross_last_file = ref("")
cross_last_rid = ref("")
cross_last_stamps = ref([])

def cross_stamps(~grid=0., m) =
  # `fname`, not `file`: a local `file` shadows the stdlib file.* module
  # (Liquidsoap Warning 6 at startup).
  fname = m["filename"]
  rid = m["rid"]
  if fname != "" and fname == cross_last_file() and rid == cross_last_rid() then
    cross_last_stamps()
  else
    own = float_of_string(default=crossfade_duration(), m["liq_cross_duration"])
    own = if own < 0. then crossfade_duration() else own end
    if grid > 0. and grid < own then
      probe = m["subwave_grid_probe"]
      kind = verified_grid(m, fname).kind
      kind_name = if kind == "" then "cross" else kind end
      log(label="protocol.subhttp", level=2, "whole-track grid applied: probe=#{probe} kind=#{kind_name} cross=#{grid}s (was #{own}s)")
    end
    own = if grid > 0. and grid < own then grid else own end
    lead = float_of_string(default=-1., m["liq_clip_lead"])
    own = if lead >= 0. then lead + clip_seam_slack else own end
    # A Hot Mix seam buffers past its lead exactly like a clip seam (HOT MIX
    # SEAMS). Only while the stretch is built: without it the seam is the plain
    # crossfade the controller's own liq_cross_duration already sizes.
    mix_lead = if hot_mix_stretch() then float_of_string(default=-1., m["liq_mix_lead"]) else -1. end
    own = if mix_lead >= 0. then mix_lead + clip_seam_slack + mix_out_late_room(m) else own end
    # A Hot Mix safe transition (HOT MIX SAFE OUT in dj_transition): the
    # outgoing bass ride (two bars) and the lead, aligned like a clip seam.
    # Only while the stretch is built, as the mix seam above.
    safe_bar = if hot_mix_stretch() then float_of_string(default=-1., m["liq_safe_out"]) else -1. end
    safe_lead = float_of_string(default=-1., m["liq_safe_lead"])
    own = if lead < 0. and mix_lead < 0. and safe_bar > 0. and safe_lead > 0. then safe_lead + 2. * safe_bar + clip_seam_slack else own end
    stamps = [
      ("liq_cross_start_duration", string(min(cross_prev_end(), float_of_string(default=cross_prev_end(), m["subwave_flow_entry"])))),
      ("liq_cross_end_duration", string(own)),
      ("liq_cross_duration", "")
    ]
    cross_prev_end := own
    cross_last_file := fname
    cross_last_rid := rid
    cross_last_stamps := stamps
    stamps
  end
end

# Remove every cross override key from what the transition EMITS. `cross`
# processes override keys on its output frames too; without this the replayed
# outgoing metadata re-sizes the incoming track's own end buffer.
def strip_cross_stamps(s) =
  metadata.map(update=true, strip=true, fun (_) -> [
    ("liq_cross_duration", ""),
    ("liq_cross_start_duration", ""),
    ("liq_cross_end_duration", ""),
    ("subwave_grid_probe", "")
  ], s)
end

# BUFFER SIZING (measured on air, 2.4.5): `cross` sizes the outgoing TAIL from its
# end duration and the incoming HEAD from its start duration, then trims both to
# the shorter one before calling this function. A single liq_cross_duration
# stamp could not keep those in step: cross re-applies the override keys it
# finds in its OWN output, and the transition replays the OUTGOING track's
# metadata, so each tail was sized by the stamp of the track BEFORE the
# outgoing one (3931 of 3997 logged transitions), while the head followed the
# incoming stamp. CROSS STAMPS above translates the controller's one stamp into
# explicit start/end values per track, and STRIP_CROSS_STAMPS keeps cross from
# re-reading them off its output.
#
# The fade length is the length actually buffered, not a stamp: the two a/b
# sources are already equal length here, so `d` from them is the one value
# that can never disagree with the buffer. The stamp is only the fallback for a
# source that cannot report its length. A mismatch is logged so a regression
# shows up in radio.log, not on air.
# EQUAL-POWER CROSSFADE (J4, settings.transitions.equalPowerCrossfade, default
# on). Linear fades meet at 0.5 + 0.5: two different songs are uncorrelated,
# so their POWERS add, 0.25 + 0.25 = -3 dB at the middle of every plain
# crossfade (measured on air: -3.3 LU median over 23 seams; offline on real
# song pairs -3.1 LU, equal-power -0.1). sin/cos gains keep in^2 + out^2 = 1 at
# every instant. Liquidsoap's own fade type="sin" is NOT this: it is sin^2, an
# S-curve whose AMPLITUDES sum to 1, so it dips exactly like linear.
# The INCOMING side rises as sin^1.5, not sin. Heard on air: a quiet live
# ending into a loud start (Peter Gabriel - D.I.Y. -> Iggy Pop - I Need More,
# 6 s cross, the outgoing ~12 dB under the incoming) came in abruptly. Such a
# seam is a fade-in out of near-silence, where the powers-add premise does not
# hold, and a plain sin brought the incoming up 3-4 dB earlier than linear
# (offline, that seam: -20.7 vs -23.8 dBFS 2.75 s in). sin^1.5 starts no
# faster than linear (equal at 25% of the cross, quieter before) and still
# holds in^2 + out^2 within 0.9 dB of 1 (lowest at sin = 2/3), against the
# 3 dB linear dip. `fx-render-test.sh eqpower` checks both.
# The fader still spans the WHOLE buffer d (the INVARIANT above holds). A plain
# song-to-song seam takes it (equal_power_seam), and so do the blend and the
# loop (EQUAL-POWER GESTURES in dj_transition); never a clip seam: two time-ALIGNED copies
# of the same audio would sum +3 dB under it, and a stem-blend clip seam is
# exactly that, the clip being rendered from the very tracks it joins.
# No initial_metadata= here: on fade.in/fade.out it only feeds the per-track
# liq_fade_* overrides, which nothing on this station stamps; the stream's own
# metadata flows through a.source/b.source unchanged.
# override=null is load-bearing: amplify's default override reads liq_amplify,
# and the incoming source carries its track's liq_amplify from the first sample,
# so without it the gain curve below is REPLACED by that track's loudness gain
# (applied a second time, it already ran before the cross): no fade-in, then a
# step of that gain when the transition hands over (heard on air: -9.2 dB).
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

# DESK BASS POT (the Hot Mix bass move and the safe transition). A DJ manages
# bass with each channel's low EQ pot, between its minimum and 0, while the
# crossfader sets the tracks' RELATIVE level, and two tracks with significant
# bass never play at once (two basslines at partial level beat against each
# other: the pumping heard on radio, which a club room hides).
# The pot mimics a Pioneer DJM low EQ (70 Hz, -26 dB at minimum): two cascaded
# first-order low shelves, each s - (1 - g) * lowpass1(s), a true shelf with no
# dip anywhere (monotonic). Its minimum, bass_pot_min, is the shelf at -26 dB;
# what that takes away is s - bass_pot_min(s); the pot adds `level` (0..1) of it
# back, so 1 is the track (to float rounding) and 0 the desk's minimum. Never
# the dry track blended with its own high-pass: that digs a notch that sweeps
# through the bass as the blend moves (-46 dB at 120 Hz a third of the way,
# heard as a wobble on every kick). Blind filter tests chose this shelf (and
# found a 180 Hz one cut too much). Every amplify passes override=null, as
# everywhere in dj_transition.
# Built on tracks (track.audio.add / amplify, one metadata-free source per
# low-pass, one muxer for the metadata), never nested source-level add /
# amplify: on 2.4.6 each source-level wrapper doubles the per-frame
# `remaining` walk below it (Build effects on tracks, liquidsoap/CLAUDE.md).
# The source-level pot nested eight deep; this renders bit-identical (the bass
# move and the safe out), and offline (--cpus 1, a 32 s seam, 3 runs) took a
# bass-move render from 4.6 s to 4.0 s and a safe-out one from 3.9 s to 3.4 s,
# a plain seam 2.5 to 2.7 s.
bass_pot_floor_db = -26.
bass_pot_centre_hz = 70.
bass_pot_stage_g = pow(10., bass_pot_floor_db / 40.)
bass_pot_corner_hz = bass_pot_centre_hz / pow(bass_pot_stage_g, 0.5)
def bass_pot_stage_t(x) =
  low = source.tracks(filter.iir.butterworth.low(frequency=bass_pot_corner_hz, order=1, source({audio = x}))).audio
  track.audio.add(normalize=false, [x, track.audio.amplify(override=null, 0. - (1. - bass_pot_stage_g), low)])
end
def bass_pot_min_t(x) = bass_pot_stage_t(bass_pot_stage_t(x)) end
def bass_pot_min(s) =
  t = source.tracks(s)
  source(t.{audio = bass_pot_min_t(t.audio)})
end
def bass_pot_lows(s) =
  t = source.tracks(s)
  source(t.{audio = track.audio.add(normalize=false, [t.audio, track.audio.amplify(override=null, -1., bass_pot_min_t(t.audio))])})
end
def bass_pot(~level, s) =
  t = source.tracks(s)
  floor = bass_pot_min_t(t.audio)
  lows = track.audio.add(normalize=false, [t.audio, track.audio.amplify(override=null, -1., floor)])
  source(t.{audio = track.audio.add(normalize=false, [floor, track.audio.amplify(override=null, fun () -> level(), lows)])})
end

def dj_transition(a, b) =
  stamp = float_of_string(default=crossfade_duration(), a.metadata["liq_cross_end_duration"])
  buffered = min(source.remaining(a.source), source.remaining(b.source))
  d = if b.metadata["subwave_flow"] != "" and float_of_string(default=1., b.metadata["subwave_flow_entry"]) <= 0. then 0.
      elsif buffered > 0. and buffered < 600. then buffered else stamp end
  if abs(d - stamp) > 0.25 then
    log(label="cross.size", level=2, "transition buffer #{d}s differs from the outgoing stamp #{stamp}s — fading over the buffer")
  end
  # CLIP SEAM ALIGNMENT. At a stem-blend clip seam (either side is the clip)
  # the controller cues X out, and Y in, `liq_clip_lead` seconds outside the
  # clip's edges, so the two sides line up only if the incoming side starts
  # exactly `lead` before the outgoing one ends. The buffer is `d`, which
  # cross_stamps sized past the lead by clip_seam_slack: the outgoing side
  # starts `d` before its end, the incoming side waits `d - lead`, and both
  # reach the same instant of the music whatever whole number of frames
  # `cross` buffered. Without it each clip seam was off by the frame cross
  # dropped (~20ms flam, scripts/stem-seam-test.sh). Both fades run over the
  # lead, from the clip's entry, so they end together and sum to unity.
  # The delay is a blank(), which is sample-accurate on 2.4.6 only: on 2.4.5 a
  # transition that starts mid-frame counts its partial first frame whole, so
  # the clip arrives up to one frame early (savonet/liquidsoap#5296's family).
  clip_meta =
    if b.metadata["subwave_clip"] == "1" then b.metadata
    elsif a.metadata["subwave_clip"] == "1" then a.metadata
    else [] end
  clip_lead = float_of_string(default=-1., clip_meta["liq_clip_lead"])
  # CUE-IN LANDING (#2003). On 2.4.x liq_cue_in lands on the next codec-frame
  # boundary at or after the cue (the ffmpeg decoder emits whole packets), up
  # to ~93ms late. At clip -> Y both sides are Y's own audio, so that is a
  # comb filter or a flam. The controller probes how late Y lands and stamps
  # it on Y (liq_clip_cue_late); here Y waits that much longer, so its first
  # sample meets the clip at the same instant of Y. An MP3 with a LAME header
  # lands EARLY by its encoder delay (#2077): the stamp is negative and Y waits
  # that much less, out of clip_seam_slack. When Y itself hands off to
  # another clip, its decoded source is still offset by the same amount.
  # Reverse the correction on exit so the new clip meets Y's actual audio.
  cue_late =
    if a.metadata["subwave_clip"] == "1" then
      float_of_string(default=0., b.metadata["liq_clip_cue_late"])
    elsif b.metadata["subwave_clip"] == "1" then
      0. - float_of_string(default=0., a.metadata["liq_clip_cue_late"])
    else 0. end
  cue_early_max = clip_seam_slack - frame.duration()
  seam_lead =
    if clip_lead >= 0. and cue_late > 0. - cue_early_max and cue_late < min(clip_lead, 0.15) then
      clip_lead - cue_late
    else clip_lead end
  if cue_late != 0. and seam_lead == clip_lead then
    log(label="clip.seam", level=2, "cue-in landing #{cue_late}s is outside (-#{cue_early_max}s, min(#{clip_lead}s, 0.15s)) — ignored, aligned on the cue")
  end
  # Bounded: cross_stamps buffers a clip seam lead + slack, give or take one
  # frame. A larger buffer means the seam was sized by something else (a
  # non-clip stamp between X and the clip would hold the clip back ~9.7s), so
  # it is logged and left as a plain crossfade rather than delayed. Sized
  # from the clip's own lead: a landing moves the aligned lead by less than
  # the slack, so it never needs a bigger buffer.
  clip_max_d = clip_lead + clip_seam_slack + frame.duration()
  # HOT MIX SEAM. The controller planned this pair beat for beat: A carries
  # `liq_mix_out` and the overlap `liq_mix_lead` (output seconds), B the same id
  # as `liq_mix_in` and its tempo stamps. B's first sample is a downbeat, and
  # it must play exactly `lead` before A ends, which is the clip seam's
  # alignment again: cross_stamps buffered lead + slack, so B waits d - lead.
  # B's cue-in lands on a codec frame (CUE-IN LANDING above); the controller
  # probes it for this seam too and stamps it as its own key, liq_mix_cue_late
  # (never the clip seam's, so neither seam reads the other's), and B waits
  # late / r more, r being the factor
  # B starts at (the late part of B's audio plays stretched). A's own cue-in
  # landed on a codec frame too, and its cue_out counts from where the cue-in
  # was asked, not where it landed, so A ends that much early or late (13 ms
  # early on air, B 13 ms ahead of the downbeat): the controller stamps
  # that landing on A as liq_mix_out_late, and B's wait moves with A's end
  # (in output seconds at A's closing tempo). The ids must
  # match: a jingle or a coast track between A and B leaves a plain crossfade
  # (the stretch block below keeps B's tempo at 1 then too). Bounded like the
  # clip seam, logged and left plain otherwise.
  mix_out = a.metadata["liq_mix_out"]
  mixing = hot_mix_stretch() and mix_out != "" and mix_out == b.metadata["liq_mix_in"]
    and a.metadata["subwave_jingle"] != "true" and b.metadata["subwave_jingle"] != "true"
    and a.metadata["liq_show_fade"] != "true"
    and a.metadata["subwave_clip"] != "1" and b.metadata["subwave_clip"] != "1"
  mix_lead = if mixing then float_of_string(default=-1., a.metadata["liq_mix_lead"]) else -1. end
  mix_r = float_of_string(default=1., b.metadata["liq_mix_tempo"])
  mix_r = if mix_r < 0.85 or mix_r > 1.15 then 1. else mix_r end
  mix_late = if mixing then float_of_string(default=0., b.metadata["liq_mix_cue_late"]) else 0. end
  mix_late = if mix_late > 0. - cue_early_max and mix_late < 0.15 then mix_late else 0. end
  mix_a_late = if mixing then float_of_string(default=0., a.metadata["liq_mix_out_late"]) else 0. end
  mix_a_late = if mix_a_late > 0. - cue_early_max and mix_a_late < 0.15 then mix_a_late else 0. end
  mix_a_q = float_of_string(default=1., a.metadata["liq_mix_end_tempo"])
  mix_a_q = if mix_a_q < 0.85 or mix_a_q > 1.15 then 1. else mix_a_q end
  mix_seam_lead = mix_lead - mix_late / mix_r + mix_a_late / mix_a_q
  mix_max_d = mix_lead + clip_seam_slack + mix_out_late_room(a.metadata) + frame.duration()
  # HOT MIX SAFE OUT: a Hot Mix seam the controller could not beat-match (a
  # tempo gap past twice the step, no trusted grid, a coast track) must never
  # overlap two unsynced kicks. The outgoing track
  # carries its bar (`liq_safe_out`) and the lead from the incoming track's
  # first sample to its own end (`liq_safe_lead`: one bar plus the incoming
  # pre-roll before its first downbeat); cross_stamps buffered two bars more.
  # Its bass pot goes to its minimum in 140 ms just before the incoming track
  # enters at full with its downbeat on the outgoing bar line (aligned like a
  # clip seam: it waits d - lead), and the outgoing highs fade over the last
  # bar. Chosen in blind listening tests: acceptable on all three pairs,
  # against two for an echo out, one for a quick cut and one for the plain
  # crossfade; the pot's single cut then beat a two-bar bass ride.
  # Not on a clip or Hot Mix seam, a jingle, a bed or break, or a show-change
  # cut; a buffer that does not fit is logged and stays the plain crossfade.
  # A PLANNED PARTNER THAT DOES NOT ARRIVE: A carries its mix plan and,
  # beside it, a safe fallback measured to its planned cut. When the track after it is not the
  # partner (a late pick let the coast in, a request landed between them), the
  # ids do not meet, so mix_lead is -1 and the safe transition takes the
  # fallback stamps. cross_stamps sized the buffer from A alone, i.e. from its
  # mix lead (16-64 s, far past two bars), so only here the bound is A's own
  # mix bound: B waits d - lead, A plays alone to its bar line. A's own cue-in
  # landing moves its end as on the mix seam (liq_mix_out_late, at its closing
  # tempo), so B's wait moves with it. Without this the seam aired as a plain
  # crossfade over the whole mix lead, two unsynced kicks. A matched seam reads
  # none of it.
  late_partner = hot_mix_stretch() and mix_out != "" and not mixing
  partner_lead = if late_partner then float_of_string(default=-1., a.metadata["liq_mix_lead"]) else -1. end
  partner_max_d = partner_lead + clip_seam_slack + mix_out_late_room(a.metadata) + frame.duration()
  partner_a_late = if late_partner then float_of_string(default=0., a.metadata["liq_mix_out_late"]) else 0. end
  partner_a_late = if partner_a_late > 0. - cue_early_max and partner_a_late < 0.15 then partner_a_late else 0. end
  # The safe out is part of Hot Mix: without the stretch its stamps are
  # ignored and the seam is the plain crossfade (hmoff renders it).
  safe_bar = float_of_string(default=-1., a.metadata["liq_safe_out"])
  safe_lead = float_of_string(default=-1., a.metadata["liq_safe_lead"])
  safing = hot_mix_stretch() and safe_bar > 0. and safe_lead > 0. and clip_lead < 0. and mix_lead < 0.
    and a.metadata["subwave_jingle"] != "true" and b.metadata["subwave_jingle"] != "true"
    and a.metadata["liq_show_fade"] != "true"
    and a.metadata["subwave_clip"] != "1" and b.metadata["subwave_clip"] != "1"
    and a.metadata["subwave_kind"] == "" and b.metadata["subwave_kind"] == ""
  safe_max_d = safe_lead + 2. * safe_bar + clip_seam_slack + frame.duration()
  safe_max_d = if late_partner and partner_lead > 0. then max(safe_max_d, partner_max_d) else safe_max_d end
  safe_seam_lead = if late_partner then safe_lead + partner_a_late / mix_a_q else safe_lead end
  b_delay =
    if clip_lead >= 0. and d > seam_lead and d <= clip_max_d then d - seam_lead
    elsif mix_lead >= 0. and d > mix_seam_lead and d <= mix_max_d then d - mix_seam_lead
    elsif safing and d > safe_seam_lead and d <= safe_max_d then d - safe_seam_lead
    else 0. end
  safe_on = safing and b_delay > 0.
  if safe_on and late_partner then
    log(label="hotmix", level=3, "safe out (planned partner missing): buffered #{d}s for the mix lead #{partner_lead}s, bar #{safe_bar}s, lead #{safe_seam_lead}s: outgoing bass pot to its minimum by #{b_delay - 0.01}s, incoming at full from #{b_delay}s, outgoing highs out by #{d}s")
  elsif safe_on then
    log(label="hotmix", level=3, "safe out: buffered #{d}s, bar #{safe_bar}s, lead #{safe_lead}s: outgoing bass pot to its minimum by #{b_delay - 0.01}s, incoming at full from #{b_delay}s, outgoing highs out by #{d}s")
  elsif safing and late_partner then
    log(label="hotmix", level=2, "safe out (planned partner missing): buffer #{d}s does not fit the mix lead #{partner_lead}s: plain crossfade")
  elsif safing then
    log(label="hotmix", level=2, "safe out: buffer #{d}s does not fit the lead #{safe_lead}s + two bars of #{safe_bar}s: plain crossfade")
  end
  if mix_lead >= 0. then
    log(label="hotmix", level=3, "buffered #{d}s, lead #{mix_lead}s, cue-in landing #{mix_late}s at x#{mix_r}, outgoing cue-in landing #{mix_a_late}s: incoming waits #{b_delay}s")
    if b_delay == 0. then
      log(label="hotmix", level=2, "buffer #{d}s does not fit the lead #{mix_lead}s + slack: not aligned, plain crossfade")
    end
  end
  if clip_lead >= 0. then
    log(label="clip.seam", level=3, "buffered #{d}s, cue lead #{clip_lead}s, cue-in landing #{cue_late}s: incoming waits #{b_delay}s")
    if d < seam_lead then
      log(label="clip.seam", level=2, "buffer #{d}s is shorter than the aligned lead #{seam_lead}s — this seam is #{seam_lead - d}s off")
    elsif d > clip_max_d then
      log(label="clip.seam", level=2, "buffer #{d}s is past the cue lead #{clip_lead}s + slack — not aligned, plain crossfade")
    end
  end
  # EFFECT ARMING. Every effect is APPLIED to the outgoing branch, but which
  # track carries the FLAG differs, which is why there is no arming state and no
  # remaining() watcher:
  #   * washout + loop ride the ENDING track (`a`) — flag, delay tap and bar
  #     length were stamped on it when it was queued.
  #   * sweep / dissolve / chop / blend ride the INCOMING pick (`b`) — chosen
  #     from the PAIR, armed only where the pair suits it (mix.effectAllowedFor).
  # Precedence: washout (which may carry the length-cap auto-arm) beats loop, and
  # loop beats every incoming-side gesture; washout also excludes dissolve and
  # chop. The queue strips the losers upstream; enforced here too.
  #
  # JINGLE SEAMS — the rotate and jingle_now both sit upstream of cross, so a
  # stinger lands BETWEEN two picks: A -> J -> B. B's entry flag was chosen and
  # validated for the A -> B pair (chop even carries A's beat period), but on air
  # it would fire on the J -> B seam, filtering, washing or chopping the station
  # ID. Both jingle sources stamp `subwave_jingle`, and an incoming-side gesture
  # stands down when the OUTGOING track is a jingle. The controller cannot do
  # this upstream: it never sees a jingle the mixer's own rotate placed.
  #
  # SHOW-BOUNDARY FADE (#1574) — liq_show_fade means the controller CUT this
  # track at a show change, so EVERY gesture stands down on both sides and the
  # seam is the plain fade.out(duration=d) below. All six reshape `a_source`
  # (the loop applies no fader at all, sweep/chop hold it hot on the log fade),
  # and over a mid-record cut there is no ending for any of that to describe.
  # They cannot merely be left alone: forcing washing/looping false would ARM
  # the `b` gestures on seams where the outgoing one used to suppress them.
  flow_out = a.metadata["subwave_flow"] != ""
  # A Flow's exit may use the incoming track's picker-selected entry gesture.
  # A Flow's entry and show-boundary cuts stay plain; its protected internal
  # joins are inside the prepared WAV and never reach dj_transition.
  boundary_fading = a.metadata["liq_show_fade"] == "true" or b.metadata["subwave_flow"] != ""
  # A Hot Mix seam is the beat-matched blend itself: no gesture on either side.
  # The controller strips them first; this keeps an old stamp from arming one.
  mixed = mix_lead >= 0.
  # HOT MIX BASS MOVE (every beat-mixed seam on a controller that saw
  # hotmix_pots). Each track's bass rides its own DESK BASS POT. A carries liq_mix_bass: "build"
  # tames its pot to the minimum over liq_mix_build output seconds before the
  # swap; "hold" (or "ride", its earlier name) keeps it up until then.
  # B carries liq_mix_punch, the output seconds after its planned start of the
  # downbeat at A's end (or its first hard kick): B enters
  # with its pot at the minimum, and the pots swap over 140 ms that END 10 ms
  # BEFORE that beat, so it lands with full bass (a ramp across the kick
  # blunted it in the blind renders) and the two basslines never overlap. In B's own time the kick comes
  # late / r earlier than planned, B having started that far into its file.
  # Only on an aligned seam (b_delay > 0) with both stamps; the ramp must also
  # finish a frame before the incoming branch ends, where `cross` hands B back
  # unprocessed. Anything else is logged and the seam keeps its plain bass.
  mix_punch =
    if mixed and b_delay > 0. and list.mem(a.metadata["liq_mix_bass"], ["hold", "build", "ride"]) then
      float_of_string(default=-1., b.metadata["liq_mix_punch"])
    else -1. end
  mix_kick = mix_punch - mix_late / mix_r
  mix_punch_end = min(mix_kick - 0.01, d - b_delay - frame.duration())
  mix_punch_start = mix_punch_end - 0.14
  bass_moving = mix_punch > 0. and mix_punch_start >= 0.
  mix_build = if a.metadata["liq_mix_bass"] == "build" then float_of_string(default=0., a.metadata["liq_mix_build"]) else 0. end
  mix_build = if mix_build < 0. or mix_build > b_delay + mix_punch_start then 0. else mix_build end
  build_note = if mix_build > 0. then "tamed to its minimum over #{mix_build}s" else "held" end
  if bass_moving then
    log(label="hotmix", level=3, "bass move: outgoing bass #{build_note} until #{b_delay + mix_punch_start}s, swapped by #{b_delay + mix_punch_end}s: incoming bass in, its first hard kick at #{b_delay + mix_kick}s")
  elsif mix_punch != -1. then
    log(label="hotmix", level=2, "bass move: the punch at #{mix_punch}s does not fit the incoming #{d - b_delay}s: plain bass")
  end
  jingle_out = a.metadata["subwave_jingle"] == "true"
  jingle_in = b.metadata["subwave_jingle"] == "true"
  # NO UNUSED OPERATORS ON A JINGLE SEAM. The seam block at the end of this
  # function reads the raw `a.source` when the outgoing side is a jingle, and
  # the raw `b.source` on any jingle seam, so the faded/effected a_source and
  # b_source below would never be connected to anything. Liquidsoap 2.4.6 does
  # not free an operator that was built but never wired in: each one stays
  # behind as its own never-started clock (`source.dynamic` + `track_audio_amplify`
  # + `fade_in`/`fade_out`, ticks 0 in `clock.dump`) and the stream clock scans
  # every one of them each frame. About 3 leaked per jingle cycle; one station
  # held 1,475 after 22 days, when the clock could no longer run in real time
  # and reset its outputs about 100 times a day (#2372). So a jingle seam builds
  # only what it airs: a_source is the raw a.source when the outgoing side is a
  # jingle, b_source is the raw b.source on every jingle seam, and the clip
  # seam's delay (b_delay) is not built on one. The outgoing washout/loop never
  # arm then either: a jingle never carries their flags.
  # (scripts/fx-render-test.sh orphans)
  washing = a.metadata["liq_washout"] == "true" and not boundary_fading and not flow_out and not mixed and not safe_on
  looping = a.metadata["liq_loop"] == "true" and not washing and not boundary_fading and not flow_out and not mixed and not safe_on
  sweeping = b.metadata["liq_sweep"] == "true" and not looping and not boundary_fading and not jingle_out and not mixed and not safe_on
  dissolving = b.metadata["liq_dissolve"] == "true" and not washing and not looping and not boundary_fading and not jingle_out and not mixed and not safe_on
  chopping = b.metadata["liq_chop"] == "true" and not washing and not looping and not boundary_fading and not jingle_out and not mixed and not safe_on
  blending = b.metadata["liq_blend"] == "true" and not looping and not boundary_fading and not jingle_out and not mixed and not safe_on
  grid = if washing or looping or chopping then verified_grid(a.metadata, a.metadata["filename"]) else no_grid end
  # A shortened buffer (for example after a skip) lacks the source tail the
  # grid described. Allow two mixer frames of buffer rounding.
  grid_covers_buffer = buffered > 0. and abs(buffered - grid.seconds) <= 2. * frame.duration() + 0.001
  # A plain song-to-song seam: no gesture flag on either side (a flag the queue
  # stripped as a loser never reaches here, so any flag present means a gesture
  # owns the fades), no jingle, no stem-blend clip, no bed or pause break
  # (subwave_kind is set only on those items, never on a song).
  def flagged(m, k) = m[k] == "true" end
  equal_power_seam =
    equal_power_crossfade() and not safe_on
    and not jingle_in and not jingle_out
    and a.metadata["subwave_clip"] != "1" and b.metadata["subwave_clip"] != "1"
    and a.metadata["subwave_kind"] == "" and b.metadata["subwave_kind"] == ""
    and not flagged(a.metadata, "liq_washout") and not flagged(a.metadata, "liq_loop")
    and not flagged(b.metadata, "liq_sweep") and not flagged(b.metadata, "liq_dissolve")
    and not flagged(b.metadata, "liq_chop") and not flagged(b.metadata, "liq_blend")
  # EQUAL-POWER GESTURES. Two gestures leave both tracks up through the middle
  # of the blend with nothing else filling it, and on linear faders they sank
  # there as a plain seam does (pink noise A/B, d=12, against the steady
  # level): the blend to -6.0 dB, each side also giving up a band, and the loop
  # to -5.1 dB. On the plain seam's curve (cos out, sin^1.5 in) they hold at
  # -3.7 dB and -3.4 dB, and neither reads above the steady level anywhere.
  # The same switch as the plain seam, so with it off every gesture renders as
  # before. Never on a delayed clip seam, whose two sides fade over the cue
  # lead, and never into or out of a bed or a pause break (subwave_kind), which
  # the plain seam leaves on linear faders too: a loop keeps its stamp when a
  # bed is queued behind its track, so that seam would otherwise be the one
  # seam into a bed on this curve. A blend stacked with another gesture keeps
  # that gesture's own fader. The sweep, the chop and the washout stay on theirs: each was tuned
  # against the log or exp fade it rides (`fx-render-test.sh sweepstep`), and
  # the dissolve's wash already fills the middle (+1.4 dB at its peak).
  eq_gesture = equal_power_crossfade() and b_delay == 0. and a.metadata["subwave_kind"] == "" and b.metadata["subwave_kind"] == ""
  eq_blend = eq_gesture and blending and not washing and not sweeping and not chopping and not dissolving
  eq_loop = eq_gesture and looping
  # FADE SHAPE per effect. exp drops the dry EARLY so the washout's tail reads
  # as a dissolve (it dips below unity mid-cross, which is the effect; the +6 dB
  # hazard is only for fades that hold full level early). log does the opposite,
  # holding the outgoing hot so the EFFECT rather than the fader does the
  # removal — a sweep over an already-quiet track is inaudible and a chop must
  # stab at full level. Loop takes NO fader here: it captures the raw outgoing
  # bar and applies its own complementary ride after the cascade; the hot fade
  # made every loop transition jump in level at its start.
  # On 2.4.6 fade.out starts reducing this short buffer before the
  # delayed incoming audio arrives. Hold the outgoing gain through the wait.
  # The incoming clock starts after blank(), at the first clip sample.
  # Clip seams only. A Hot Mix seam and a safe out wait b_delay too, and keep
  # their own faders (HOT MIX SEAMS, HOT MIX SAFE OUT).
  aligned = clip_lead >= 0. and b_delay > 0. and not (jingle_in or jingle_out)
  def clip_fade(~rising, s) =
    def gain() =
      start = if rising then 0. else b_delay end
      x = (source.elapsed(s) - start) / (d - b_delay)
      x = min(1., max(0., x))
      if rising then x else 1. - x end
    end
    amplify(override=null, gain, s)
  end
  a_fade = d - b_delay
  # The safe out and the bass move rebuild the outgoing side from the raw
  # a.source below, so a fader built here for them would never be wired in
  # and would leak a clock, as on a jingle seam (#2372; 5 to 6 per minute of
  # repeated safe-out or linear bass-move seams, `fx-render-test.sh orphans`).
  a_source =
    if jingle_out or safe_on or bass_moving then
      a.source
    elsif washing then
      fade.out(duration=a_fade, type="exp", initial_metadata=a.metadata, a.source)
    elsif sweeping or chopping then
      fade.out(duration=a_fade, type="log", initial_metadata=a.metadata, a.source)
    elsif looping then
      a.source
    elsif aligned then
      clip_fade(rising=false, a.source)
    elsif equal_power_seam or eq_blend then
      equal_power_fade(span=d, rising=false, a.source)
    else
      fade.out(duration=a_fade, initial_metadata=a.metadata, a.source)
    end
  # HOT MIX BASS MOVE, outgoing side (timings above). The crossfader moves the
  # outgoing track's level as on any seam, but its bass rides its own pot: the
  # pot's minimum (everything but the bass) takes the same fader as a plain
  # seam, and the bass it holds back is added from the unfaded track at the
  # pot's level, so the bass keeps its energy through the blend ("hold"), or
  # is tamed down to the minimum over the build ("build"), and in either case
  # is at the minimum by the swap, as the incoming pot opens. At the start
  # (pot at 0, fader at 1) this is the track itself. The gain is read once a
  # frame, so the 140 ms swap moves in frame steps, like the incoming pot.
  a_source =
    if bass_moving then
      pot_src = a.source
      p0 = b_delay + mix_punch_start
      p1 = b_delay + mix_punch_end
      def out_open() =
        e = source.elapsed(pot_src)
        build =
          if mix_build <= 0. or e <= p0 - mix_build then 1.
          elsif e >= p0 then 0.
          else 1. - (e - (p0 - mix_build)) / mix_build end
        flick = if e <= p0 then 1. elsif e >= p1 then 0. else 1. - (e - p0) / (p1 - p0) end
        build * flick
      end
      rest = bass_pot_min(pot_src)
      rest =
        if equal_power_seam then equal_power_fade(span=d, rising=false, rest)
        else fade.out(duration=a_fade, initial_metadata=a.metadata, rest) end
      add(normalize=false, [rest, amplify(override=null, out_open, bass_pot_lows(pot_src))])
    else
      a_source
    end

  # HOT MIX SAFE OUT, outgoing side (timings above): the track itself until
  # the swap, its bass pot turned to the minimum in 140 ms that end 10 ms
  # before the incoming track's first sample (its pre-roll before the
  # downbeat), so the two basses never overlap, then its highs faded out
  # linearly over the last bar. A long bass ride pumps,
  # so the pot moves once, fast. Gains read once a frame, as every fade here.
  # From the raw a.source: no gesture or other fader is armed on a safe seam.
  a_source =
    if safe_on then
      safe_src = a.source
      safe_cut_to = b_delay - 0.01
      safe_cut_from = safe_cut_to - 0.14
      safe_fade_from = d - safe_bar
      def safe_open() =
        e = source.elapsed(safe_src)
        if e <= safe_cut_from then 1.
        elsif e >= safe_cut_to then 0.
        else 1. - (e - safe_cut_from) / (safe_cut_to - safe_cut_from) end
      end
      def safe_level() =
        e = source.elapsed(safe_src)
        if e <= safe_fade_from then 1.
        elsif e >= d then 0.
        else 1. - (e - safe_fade_from) / (d - safe_fade_from) end
      end
      amplify(override=null, safe_level, bass_pot(level=safe_open, safe_src))
    else
      a_source
    end

  # SWEEP ENVELOPE — riding the filter out of a track. Cutoffs move in
  # LOG-frequency space (pow) throughout; linear Hz ramps read as
  # nothing-then-everything.
  a_source =
    if sweeping then
      log("DJ sweep: closing the filter over the outgoing track (d=#{d}s)")
      sweep_src = a_source
      # Close FAST and DEEP — 9 kHz to 1.1 kHz over the first 45% of the blend —
      # so the choke arrives while the outgoing is still loud. A shallower close
      # over 70% was inaudible under the fade.
      def sweep_cut() =
        e = source.elapsed(sweep_src)
        e = if e < 0. then 0. else e end
        t_close = 0.45 * d
        t_hold  = 0.55 * d
        t_back  = 0.85 * d
        # Dive, touch the floor briefly, then PARTIALLY re-open as the incoming
        # takes over — a sustained floor reads as "the track went quiet".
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
        9000.0 * pow(1100.0 / 9000.0, depth)      # 9 kHz open → 1.1 kHz floor
      end
      # LEVEL. Heard on air as a step: the sweep's level jumped twice, which
      # stands out once plain seams hold their level (the equal-power curve).
      # Measured with `fx-render-test.sh sweepstep` (pink noise A/B, sweep
      # minus the LINEAR plain fade): −1.4 dB the instant it engaged, then a
      # 3.5 dB climb to +1.8 dB from 35% to 45% of the blend; on real pairs
      # (14 s cross) the climb reached +4.9 dB.
      # ENGAGE: the filtered mix is not transparent even at its open 9 kHz
      # cutoff, so swapping the raw track for it stepped the level down. The
      # raw track hands over to it over the first 6% of the blend instead.
      # MAKEUP: the choke loses about 1 dB of the outgoing early, so +1 dB while
      # it closes; but the hot log fade keeps the outgoing up late, where the old
      # +2.6 dB makeup (×1.35 from 30% to 50%) became the climb, so it eases to
      # −1.1 dB from 40% to 70%. The blend now holds within −0.4..+0.6 dB of the
      # linear plain fade on pink noise. A bright outgoing still dips while the
      # cutoff bottoms out (the choke itself, up to −3 dB on real music).
      # The sweep never takes the equal-power curve (equal_power_seam excludes
      # it), so against an equal-power plain seam it still sits about 2 dB
      # under from 25% to 67% of the blend: a gradual dip, not a step.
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
      # PARALLEL DRY BLEED — why the stages run full-wet. Wetness on cascaded
      # stages MULTIPLIES the dry path (0.35 x 0.35 ~= 12% ~= -18 dB), so a
      # wetness cap craters the mid-band. An explicit dry branch around a
      # full-wet chain gives a hard floor: once engaged, 30% of the untouched
      # track reaches the mix however deep the cutoff dives, ~-9.5 dB under the
      # early makeup (x1.12) and ~-11.6 dB under the late one (x0.88).
      swept = filter.rc(frequency=sweep_cut, mode="low", wetness=1.,
                filter.rc(frequency=sweep_cut, mode="low", wetness=1., a_source))
      # Built on tracks (see the dissolve block): one muxer, for a_source's
      # metadata and track marks, instead of three source-level amplify
      # muxers around the add, which walked the faded track 8 times a frame
      # (live 2.4.6 mixer, every seam a sweep, the ducks on tracks too: 12.7%
      # of a core, now 7.9%). Same operators and summation order,
      # bit-identical render.
      sweep_in = source.tracks(a_source)
      sweep_mix = track.audio.add(normalize=false,
        [track.audio.amplify(override=null, fun () -> 1.0 - 0.70 * sweep_engage(), sweep_in.audio),
         track.audio.amplify(override=null, fun () -> 0.75 * sweep_engage(), source.tracks(swept).audio)])
      source(sweep_in.{audio = track.audio.amplify(override=null, sweep_gain, sweep_mix)})
    else
      a_source
    end
  # BLEND (spectral handover) — armed with the other gestures above. The
  # OUTGOING track hands its lows then its mids
  # (by ~65% of the blend) to the incoming, keeping only its highs, while the
  # incoming arrives lows-first (b-side block further down). Armed only between
  # COMPATIBLE tracks (mix.effectAllowedFor). At e=0 the HPF sits at 30 Hz, i.e.
  # transparent, so the engage is seamless.
  a_source =
    if blending then
      log("DJ blend: spectral handover into the next track (d=#{d}s)")
      ha_src = a_source
      def blend_hp() =
        e = source.elapsed(ha_src)
        e = if e < 0. then 0. else e end
        t_end = 0.65 * d
        x = if e >= t_end then 1.0 else e / t_end end
        sxx = 3.0 * x * x - 2.0 * x * x * x
        30.0 * pow(1800.0 / 30.0, sxx)            # 30 Hz → 1.8 kHz (log space)
      end
      # SUBTRACT-HPF: filter.rc mode="high" is BROKEN (a static 400 Hz HPF
      # collapses music to -115 dB on 2.2.5; a 40 Hz HPF on a 440 Hz tone
      # renders -inf on 2.4.4). Build the high-pass as dry - lowpass(dry).
      blend_low = filter.rc(frequency=blend_hp, mode="low", wetness=1., a_source)
      # Built on tracks (see the dissolve block): the subtraction as track
      # operators under one muxer, where the source-level add and amplify
      # walked the faded track three times a frame. Same operators and
      # summation order, bit-identical render.
      blend_in = source.tracks(a_source)
      source(blend_in.{audio = track.audio.add(normalize=false,
        [blend_in.audio, track.audio.amplify(override=null, -1., source.tracks(blend_low).audio)])})
    else
      a_source
    end
  # WASHOUT ENVELOPE — the track echoes out: a tempo-synced delay tail beside
  # the exp fade. The dry side is the exp-faded track, untouched. Beside it the
  # UN-FADED track is sent into a delay (the THROW), the send closes at 35% of
  # the blend, and the repeats ring out on their own.
  #
  # This build's `comb` is a ONE-SHOT feed-forward echo (see the LOOP block):
  # `feedback` is the level, in dB, of a SINGLE delayed copy, so no one comb can
  # ring. The tail is the loop's CASCADE OF DOUBLING DELAYS with the level
  # doubled in dB at each stage: combs at tap, 2*tap, 4*tap, 8*tap with copies
  # at g, 2g, 4g, 8g dB multiply out to fifteen repeats, one per tap, each g dB
  # under the last (1 kHz burst through the harness: fifteen echoes stepping
  # down 1.6 to 2.2 dB, the darkening included, and silence at the sixteenth).
  # g is sized so the tail falls 24 dB over its ring, which is fifteen taps or
  # half the blend, whichever is shorter, so a slow tap does not ring into the
  # incoming track's arrival and a fast one still decays.
  #
  # WHY A THROW. The old tail was one copy of the FADED track, and the exp fade
  # drops about 6 dB a second, so that copy was gone with the dry: on pink noise
  # the outgoing side was 16 dB down two seconds into a 12 s blend and the mix
  # sank to -11.8 dB under the linear incoming fade, which is all that was left
  # (a 9 s fade-in from near-silence, not a washout). Fed from the un-faded
  # track, the tail holds the mix at -5 to -6 dB from the first second to the
  # middle of the blend, and no window reads above the track's own level.
  #
  # The cascade passes its input through, so the send is subtracted once and
  # only the repeats reach the mix (the dissolve's PURE-COPY isolation): the
  # un-faded track itself never does. The repeats must be dead before the
  # transition source truncates at d or they click off, so every stage's level
  # releases to -90 dB from 85% to 97%. Tap length (liq_washout_delay) is
  # stamped by the controller, tempo-synced to a dotted eighth of the track's
  # BPM. The send is the raw a.source: under a sweep on the same seam the
  # repeats are of the unfiltered track, and the tail's own lowpass darkens
  # them.
  a_source =
    if washing then
      measured = grid_covers_buffer and grid.kind == "washout" and grid.interval >= 0.18 and grid.interval <= 0.45
      wd = if measured then grid.interval else float_of_string(default=0.30, a.metadata["liq_washout_delay"]) end
      wd = if wd < 0.05 then 0.30 else wd end
      log("DJ washout: echoing the outgoing track out, tap=#{wd}s (d=#{d}s, grid=#{measured})")
      wash_src = a_source
      t_ring = if 15. * wd < 0.5 * d then 15. * wd else 0.5 * d end
      tap_db = 0. - 24. * wd / t_ring
      # Never steeper than 6 dB a tap. On a very short seam (a stinger's, or a
      # station crossfade of a second) the ring is a fraction of one tap and
      # the step would run to tens of dB; the send below is scaled UP by the
      # same sum, so the un-faded track would enter the cascade thousands of
      # times over and lean on the subtraction to cancel it exactly.
      tap_db = if tap_db < -6. then -6. else tap_db end
      # While the send is open the fifteen repeats overlap, and for a track
      # that does not repeat itself their POWERS add. The send is scaled by
      # that sum so the tail sits at one level whatever the tap: nominally
      # -4 dB under the track, measured -6.8 dB on pink noise once the
      # darkening lowpass has had its share. A sustained tone that repeats
      # exactly at the tap adds in amplitude instead: +5.0 dB over the track
      # for about three seconds at 100 Hz, 5 to 10 dB under it half a hertz
      # off the peak. `fx-render-test.sh gestures` bounds it at +6 dB, and the
      # bus compressor meets it on air.
      tap_pow = pow(10., tap_db / 10.)
      taps_pow = tap_pow * (1. - pow(tap_pow, 15.)) / (1. - tap_pow)
      send_peak = pow(10., -4. / 20.) / sqrt(taps_pow)
      # The send swells in while the exp fade pulls the dry away (by 7% of the
      # blend: slower, and the mix dipped 7 dB in the second second before the
      # tail arrived), holds, and closes over one tap.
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
      # One stage's copy level, in dB: `stage` times the per-tap step, then the
      # release.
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
      # Darkening. A lowpass on the repeats closes across the window (9 kHz ->
      # 3 kHz), so the tail recedes as it rings. Wet ramps in: an RC at 9 kHz
      # is not transparent. The dry side does not pass through it.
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
      # Built on tracks (see the dissolve block): the send, the cascade and the
      # subtraction as track operators, one metadata-free source for filter.rc
      # and one muxer at the end for a_source's metadata and track marks.
      wash_in = source.tracks(a_source)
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
    else
      a_source
    end
  # DISSOLVE ENVELOPE — a smear of early reflections: comb -> cascaded damped
  # lowpass -> late makeup, on the linear-faded track. Two things set it apart
  # from the washout's echo:
  #   1. FOUR parallel combs at mutually prime, tempo-UNRELATED delays
  #      (89/113/151/181 ms) instead of a tempo-synced cascade, so the copies
  #      smear into ambience instead of a rhythmic pulse. No allpass exists in
  #      the proven kit, so diffusion comes from the prime spread plus damping.
  #      Each comb is ONE-SHOT (see the LOOP block), so this is four delayed
  #      copies of the fading track, not a multi-second reverb tail.
  #   2. The damping lowpass closes deeper (7 kHz -> 1.2 kHz).
  # Each comb's copy is isolated from its dry pass-through (the -4x subtraction
  # below) so the wash can run hot without multiplying the dry path.
  a_source =
    if dissolving then
      log("DJ dissolve: reverb wash under the next track (d=#{d}s)")
      diss_src = a_source
      def diss_fb() =
        e = source.elapsed(diss_src)
        e = if e < 0. then 0. else e end
        # Per-tap level of each comb's single copy, in dB. Tuned by ear when the
        # comb was assumed to recirculate; it does not, so this is a level, not
        # a decay rate (a longer, recirculating wash is follow-up work).
        fb_max = -0.5
        fb_off = -90.0
        # Swell early, as in the washout. The dissolve rides the LINEAR fade,
        # so the copies are seeded while the track is still near full level.
        t_swell = 0.10 * d
        t_hold  = 0.80 * d
        t_rel   = 0.93 * d
        if e < t_swell then
          x = e / t_swell
          s = 3.0 * x * x - 2.0 * x * x * x
          fb_off + s * (fb_max - fb_off)
        elsif e < t_hold then
          fb_max
        elsif e < t_rel then
          fb_max + ((e - t_hold) / (t_rel - t_hold)) * (fb_off - fb_max)
        else
          fb_off
        end
      end
      # Late makeup so the wash sits PRESENT over the incoming fade-in. It comes
      # up only after the fade has dropped the dry, so it lifts the wash and
      # never bumps the still-audible song.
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
      # Darkening: a lowpass closing across the window makes the wash recede.
      # Wet ramps in rather than engaging at cross start, as in the washout.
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
      # PURE-COPY isolation: comb passes its input through, so summing four
      # combs directly would force a 0.25 weight to keep the dry at unity and
      # bury the copies 12 dB down (measured: a -44 dB mid-cross crater).
      # Subtracting the dry leaves ONLY the four delayed copies.
      #
      # ONE subtraction for all four taps, never one per tap (#1565). The
      # per-tap form is algebraically identical (bit-identical over 60s) but
      # adds twelve full-frame operators on Liquidsoap's SINGLE streaming
      # thread: offline throughput ~345 vs ~645 audio-seconds per 10s of CPU
      # (1.87x), and on air it stalled the clock on ~1 dissolve in 5
      # ("Latency is too high: we must catchup 0.20-0.46 seconds").
      # Two measured non-savings, so nobody re-derives them: removing the second
      # darkening lowpass is inside run-to-run noise (754 vs 762), and dropping
      # to two combs buys ~15%. A host that still cannot afford the dissolve
      # turns it off (`transitions.effects.dissolve`) rather than thinning it.
      # scripts/fx-render-test.sh mirrors this shape; keep them in lockstep.
      #
      # BUILT ON TRACKS, not sources (same DSP, bit-identical render). Every
      # source asks its own `remaining` once per frame, and that call walks
      # its whole subgraph, uncached. A source-level `amplify`/`comb` is a
      # muxer over the effect AND its input (for the metadata), so each one
      # walks its input twice: the source-level wash reached the fading
      # track 82 times per walk, and every operator above the cross walks it
      # again (live 2.4.6 mixer, every seam a dissolve: 23.9% of a core,
      # against 7.7% for a plain seam). As tracks, with one muxer
      # (no metadata, no track marks) for filter.rc, it is 12. The wash
      # carries no metadata now; it only ever duplicated the dry side's.
      # With the ducks on tracks too, an all-dissolve mixer now costs 8.1%.
      a_audio = source.tracks(a_source).audio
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
      # Dry (faded) + wash: the track walks out through its own ambience.
      add(normalize=false, [a_source, source({audio = wash})])
    else
      a_source
    end
  # CHOP ENVELOPE — crossfader cut: rhythmic gating of the outgoing track,
  # opening AT each beat start so the downbeat transient survives. Pure
  # `amplify` over source.elapsed(). Runs on its own compressed clock
  # dd = min(d, 10s) — stretched over a long crossfade the cut reads as slow
  # pumping (#861). Four envelopes ride that clock:
  #   * RATE accelerates, quarters -> eighths -> sixteenth stutter. Divisions
  #     are p/2 and p/4, so every beat start stays a gate-open.
  #   * DUTY tightens, and the FLOOR under the closed gate drops to silence only
  #     after the first quarter (full silence between the first stabs reads as
  #     dropouts).
  #   * WET ramps the gesture in, so gain is exactly 1 at e=0.
  #   * MASTER silences the branch by 92% of dd. The incoming fade runs on the
  #     same dd (see b_source below), or a crossfade longer than 10s leaves a
  #     hole once the chop is done.
  # Gate edges are written as ~12 ms smoothsteps, but an amplify getter is read
  # once per 20 ms frame (frame.duration, measured on 2.4.5), so on air every
  # edge is a frame-wide step and the smoothstep only shapes which frames open.
  # Averaging the gate over each frame took just 1.2 dB off the edge splatter
  # (1 kHz sine, -50.3 -> -51.5 dB), so softer edges need an audio-rate
  # envelope, not a finer formula here.
  chop_dd = if d > 10. then 10. else d end
  a_source =
    if chopping then
      measured = grid_covers_buffer and grid.kind == "chop"
        and grid.interval >= 0.25 and grid.interval <= 0.75 and grid.beat_before_end > 0.
      p = if measured then grid.interval else float_of_string(default=0.5, b.metadata["liq_chop_period"]) end
      p = if p <= 0.05 then 0.5 else p end
      dd = chop_dd
      # The measured beat is d - beat_before_end seconds into this buffer.
      # Adding two whole beats keeps the clock nonnegative at every rate.
      phase_offset = if measured then 2. * p + grid.beat_before_end - d else 0. end
      log("DJ chop: cutting the outgoing track on the beat (p=#{p}s, dd=#{dd}s, d=#{d}s, grid=#{measured})")
      chop_src = a_source
      def chop_gain() =
        e = source.elapsed(chop_src)
        e = if e < 0. then 0. else e end
        # Accelerating clock: quarters → eighths → sixteenth stutter.
        pp =
          if e < 0.40 * dd then p
          elsif e < 0.72 * dd then 0.5 * p
          else 0.25 * p
          end
        cycles = (e + phase_offset) / pp
        ph = cycles - float_of_int(int_of_float(cycles))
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
        eps = 0.012 / pp                         # ~12 ms edges, in phase units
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
        # Engage ramp: gain 1.0 at e=0, gate fully in by 8% of the gesture.
        t_eng = 0.08 * dd
        wet =
          if e >= t_eng then 1.0
          else
            x = e / t_eng
            3.0 * x * x - 2.0 * x * x * x
          end
        g = 1.0 - wet * (1.0 - g_gate)
        # Master release: the rest of the buffer belongs to the incoming ramp.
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
      chop_in = source.tracks(a_source)
      source(chop_in.{audio = track.audio.amplify(override=null, chop_gain, chop_in.audio)})
    else
      a_source
    end
  # LOOP ENVELOPE — exit loop: the last bar of the OUTGOING track is caught in a
  # loop as the dry is hard-cut, rides in tempo under the pick, then filters down
  # and releases.
  #
  # Measured on the v2.4.5 image (#863): this build's `comb` is a ONE-SHOT
  # feed-forward echo, NOT recirculating — one burst in yields exactly one
  # delayed copy whatever the feedback, so no single comb can loop. Hence a
  # CASCADE OF DOUBLING DELAYS: K combs at bar, 2*bar, 4*bar, 8*bar convolve to
  # taps at every multiple 0..(2^K-1) of bar, so a one-bar capture tiles
  # and terminates by construction. At feedback=0.0 every copy sits at the
  # capture's own level whatever the stage count. Later stages are built only
  # when their delay < d, since a tap at >= d is never heard.
  #
  # FRAME RULES (measured on 2.4.5, 1 kHz tone through the cascade). Two
  # properties of this build decide whether the tiling is actually gapless:
  #   * an amplify getter is read once per 20 ms frame, at the frame's START,
  #     so the dry gate can only close on a frame boundary;
  #   * a comb built inside the transition never stores its FIRST frame in the
  #     delay line: a 0.2 s burst through comb(delay=1.0) comes back as
  #     [1.02, 1.20), its opening frame missing.
  # Together they put a dropout at EVERY repeat: the old gate (close at bar,
  # bar to the nearest 0.01 s) aired 17-23 windows of silence over one
  # transition, a full 20 ms hole per repeat when bar sat on the frame grid and
  # about 10 ms when it did not. So the bar is snapped to the frame grid and the
  # gate stays open ONE extra frame: the dry covers the frame no comb kept, and
  # each comb's loop is then the bar starting one frame in. Measured: no 5 ms
  # window more than 1 dB off the capture level at bar 1.33, 1.87 or 2.0. The
  # snap moves the loop's tempo by at most 10 ms a bar; it is a tape loop with
  # no beat phase anyway (below).
  #
  # Verified grid timing puts the buffer start on a downbeat and supplies the
  # measured bar. The BPM fallback captures a bar-length slice of the tail.
  a_source =
    if looping then
      measured = grid_covers_buffer and grid.kind == "loop" and grid.interval >= 1.2 and grid.interval <= 3.4
      bar = if measured then grid.interval else float_of_string(default=2.0, a.metadata["liq_loop_bar"]) end
      bar = if bar <= 0.2 then 2.0 else bar end
      fd = frame.duration()
      bar = fd * float_of_int(int_of_float(bar / fd + 0.5))
      log("DJ loop: catching a bar of the outgoing track (bar=#{bar}s, d=#{d}s, grid=#{measured})")
      loop_src = a_source
      # Dry gate: unity through the capture pass plus the one frame the combs
      # drop (FRAME RULES above), then the hard cut. Everything after is the
      # cascade re-emitting that bar. The half-frame margin keeps an
      # accumulated elapsed() a hair under a boundary from opening one more.
      def loop_dry() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        if e < bar + 0.5 * fd then 1.0 else 0.0 end
      end
      # Ride-out darkening: the cutoff closes 9 kHz -> 2.5 kHz over the back
      # half. Wet stays 0 through the capture pass and ramps in only after the
      # cut, because the still-audible dry passes through this chain too.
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
      # Complementary ride: the loop is built from the raw capture so every
      # repeated bar has a stable internal level, and this outer envelope gives
      # back headroom as the incoming rises. It is the outgoing half of the
      # plain seam's equal-power pair when that curve is on (EQUAL-POWER
      # GESTURES above), else linear. A log-faded outgoing here stays hot
      # through the capture pass and produces an audible level jump.
      def loop_gain() =
        e = source.elapsed(loop_src)
        e = if e < 0. then 0. else e end
        if e >= d then 0.0 elsif eq_loop then cos(half_pi * e / d) else 1.0 - e / d end
      end
      # Built on tracks (see the dissolve block): the gate and the cascade as
      # track operators, one metadata-free source for filter.rc and one muxer
      # at the end for a_source's metadata and track marks. As nested
      # source-level operators each stage doubled the per-frame walk: the
      # outgoing track was walked 32 times at bar 2.0, d 10, now 2 (live 2.4.6
      # mixer, every seam a loop, the ducks on tracks too: 12.9% of a core, now
      # 6.3%, a plain seam's cost). Same operators, bit-identical
      # render, same metadata (one copy of a_source's, as before).
      loop_in = source.tracks(a_source)
      gated  = track.audio.amplify(override=null, loop_dry, loop_in.audio)
      looped = track.audio.comb(delay=bar, feedback=0.0, gated)
      looped = track.audio.comb(delay=2.0 * bar, feedback=0.0, looped)
      looped = if 4.0 * bar < d then track.audio.comb(delay=4.0 * bar, feedback=0.0, looped) else looped end
      looped = if 8.0 * bar < d then track.audio.comb(delay=8.0 * bar, feedback=0.0, looped) else looped end
      # feedback=0.0 emits each delayed copy at 0 dB, and because the dry gate
      # keeps exactly one bar and the delays double, the copies occupy
      # non-overlapping bar slots at unity. NEVER apply global makeup to the
      # cascade: it doubles the direct capture pass before any delayed copy
      # exists, recreating the ~+6 dB transition-entry jump.
      looped = source({audio = looped})
      looped = filter.rc(frequency=loop_cut, mode="low", wetness=loop_wet,
                 filter.rc(frequency=loop_cut, mode="low", wetness=loop_wet, looped))
      source(loop_in.{audio = track.audio.amplify(override=null, loop_gain, source.tracks(looped).audio)})
    else
      a_source
    end
  # The chop is the one gesture whose incoming fade does NOT span the buffer:
  # the outgoing branch is silenced on the compressed chop clock (MASTER, 92%
  # of chop_dd), so a fade over the full d left the seam empty from there to d.
  # Measured on pink noise against the plain crossfade: at d=30 the old seam sank
  # to -47.4 dB (track -37, plain cross -39.6), at d=14 to -41.9 dB; fading in
  # over chop_dd holds it at or above -40.4 dB and never above the track's own
  # level. This is not the +6 dB hazard in the invariant above, which needs the
  # outgoing still up when the incoming arrives; here it is already gone. For
  # d <= 10, chop_dd == d and the render is byte-identical.
  b_fade = if chopping then chop_dd else d end
  # A clip seam's incoming side waits b_delay (CLIP SEAM ALIGNMENT above) and
  # fades over the lead, so both fades still end together. A Hot Mix seam
  # waits too and may take the equal-power curve, whose outgoing side still
  # spans the full d: one slack (0.1 s) longer than the incoming fade over an
  # eight-bar overlap, inaudible, and every other seam stays as it was.
  b_fade = if b_delay > 0. then d - b_delay else b_fade end
  # A safe-out seam's incoming track enters at full on its downbeat: 10 ms
  # only, against a click at a cue-in mid-waveform.
  b_fade = if safe_on then 0.01 else b_fade end
  b_source =
    if jingle_in or jingle_out then
      b.source
    elsif aligned then
      clip_fade(rising=true, b.source)
    elsif equal_power_seam or eq_blend or eq_loop then
      equal_power_fade(span=b_fade, rising=true, b.source)
    else
      fade.in(duration=b_fade, initial_metadata=b.metadata, b.source)
    end
  # INCOMING SIDE. Every effect here releases by driving WETNESS to 0, never by
  # parking the cutoff open: an RC filter at its open cutoff is still not
  # transparent, and the branch operators vanish at the d boundary, so the track
  # must be bit-clean before then.
  #
  # BLEND, incoming side: the pick arrives lows-first, a lowpass opening
  # 250 Hz -> 9 kHz as the outgoing HPF climbs.
  b_source =
    if blending then
      bin_src = b_source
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
    else
      b_source
    end
  # SWEEP, incoming side — two moves, both fully out well before the outgoing
  # track is gone. SURFACING: a lowpass opens 500 Hz -> 9 kHz while the old
  # track still dominates; it must open fast and early, or the muffle outlives
  # the transition. Then the BASS SWAP below.
  b_source =
    if sweeping then
      in_src = b_source
      def surf_cut() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_open = 0.30 * d
        x = if e >= t_open then 1.0 else e / t_open end
        s = 3.0 * x * x - 2.0 * x * x * x
        500.0 * pow(9000.0 / 500.0, s)            # 500 Hz → open, log space
      end
      def surf_wet() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_from = 0.20 * d
        t_to   = 0.32 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        1.0 - (3.0 * x * x - 2.0 * x * x * x)     # wet 1 → 0 (fully dry by 32%)
      end
      # BASS SWAP — hold the pick's low end back so two basslines never fight
      # across the long blend, then release. It releases earlier than a club
      # bass-swap would: with both tracks processed the middle of the blend goes
      # near-silent. Built as a SUBTRACT-HPF (mode "high" is broken, see the
      # blend block): subtract the track's own <160 Hz content, then ease that
      # subtraction to zero.
      def bass_amt() =
        e = source.elapsed(in_src)
        e = if e < 0. then 0. else e end
        t_from = 0.38 * d
        t_to   = 0.55 * d
        x = if e <= t_from then 0.0 elsif e >= t_to then 1.0 else (e - t_from) / (t_to - t_from) end
        0.0 - (1.0 - (3.0 * x * x - 2.0 * x * x * x))
      end
      bs = filter.rc(frequency=surf_cut, mode="low", wetness=surf_wet,
             filter.rc(frequency=surf_cut, mode="low", wetness=surf_wet, in_src))
      bs_low = filter.rc(frequency=160., mode="low", wetness=1., bs)
      # Built on tracks, as the outgoing side: one muxer for the pick's
      # metadata.
      bs_in = source.tracks(bs)
      source(bs_in.{audio = track.audio.add(normalize=false,
        [bs_in.audio, track.audio.amplify(override=null, bass_amt, source.tracks(bs_low).audio)])})
    else
      b_source
    end
  # HOT MIX BASS MOVE, incoming side (timings above): bass off from B's first
  # sample, back in the ramp just before its first hard kick. B's own time:
  # the move runs before the wait below delays it. Like every fade here the
  # gain is read once a frame, at the frame's END (source.elapsed counts the
  # frame just pulled), so the ramp moves in frame steps and finishes up to a
  # few frames EARLY, never late, which is the safe side of the kick: measured
  # on 2.4.6 (a real pair), steps every 20 ms, done 52 ms ahead of its
  # planned end, the steps' added highs 15 dB under the high-pass's own phase
  # residual (no click). The stdlib fade.in is the same per-frame amplify
  # (mkfade), so it buys no accuracy. The pot is the desk shelf above: at its
  # minimum through the blend, open to 0 in the ramp, and then the track itself,
  # which it must be before `cross` hands B back unprocessed.
  b_source =
    if bass_moving then
      punch_src = b_source
      def punch_gain() =
        e = source.elapsed(punch_src)
        if e <= mix_punch_start then 0.
        elsif e >= mix_punch_end then 1.
        else (e - mix_punch_start) / (mix_punch_end - mix_punch_start) end
      end
      bass_pot(level=punch_gain, punch_src)
    else
      b_source
    end
  b_source =
    if aligned then
      # blank truncates to samples. Round the microsecond cue correction
      # to the nearest sample, keeping the fade and metadata clocks intact.
      wait = b_delay + 0.5 / float(audio.samplerate())
      sequence(merge=true, [blank(duration=wait), b_source])
    elsif b_delay > 0. and not (jingle_in or jingle_out) then
      sequence(merge=true, [blank(duration=b_delay), b_source])
    else
      b_source
    end
  # A JINGLE IS NEVER BLENDED. cross sizes this buffer from the SHORTER side, so
  # for a three-second stinger `d` is the stinger's whole length: summed, it
  # aired as nothing but its own fade-in under the outgoing track, reaching full
  # level on its last sample (scripts/fx-render-test.sh jingledry with the old
  # `add` restored: -58 dB rising to -36 dB against a -36 dB track). The outgoing
  # track fades over the same buffer as before and the stinger then plays dry,
  # start to finish. An outgoing jingle is not faded either, so one long enough
  # to have a tail of its own keeps its last words, into a track or into another
  # jingle. This is the one seam the INVARIANT above does not describe.
  seam =
    if b.metadata["subwave_flow"] != "" and float_of_string(default=1., b.metadata["subwave_flow_entry"]) <= 0. then
      (sequence([a.source, b.source]) : source)
    elsif jingle_in or jingle_out then
      (sequence([(if jingle_out then a.source else a_source end), b.source]) : source)
    else
      add(normalize=false, [a_source, b_source])
    end
  # Carry the incoming clock mark at the same delay as its audio.
  seam = if b.metadata["subwave_flow"] != "" then
    metadata.map(update=false, fun(_) -> b.metadata, seam)
  elsif not (jingle_in or jingle_out) and b.metadata["subsonic_id"] != "" then
    seam = insert_metadata(seam)
    seam.insert_metadata(new_track=false, [
      ("subwave_clock_id", b.metadata["subsonic_id"]),
      ("subwave_clock_filename", b.metadata["filename"]),
      ("subwave_clock_rid", b.metadata["rid"]),
      ("subwave_clock_clip", b.metadata["subwave_clip"]),
      ("subwave_clock_delay", string(b_delay))
    ])
    seam
  else seam end
  strip_cross_stamps(seam)
end

# The PRE-cross handle for the on_metadata hook attached further down. Hooking
# the post-cross source fires TWICE per transition (dj_transition's fades both
# pass initial_metadata= and the outgoing track wins), stranding the UI one song
# behind. Also what the starve guard samples.
music_meta = music

# Hard ceiling on how far ahead voice_marker may push voice_until. The gate
# fails toward SERVING jingles: a duration that measures wrong (corrupt header,
# a filename resolving to other media) would otherwise silence the rotate for
# that long, with nothing in the log to say why.
VOICE_GATE_MAX_SEC = 120.

# The gate arms at the clip's on_metadata, so a jingle handed to the rotate
# inside the ~1s say.txt poll seam is covered by neither this nor the
# controller's waitForJingleClear. intro_queue arms it too, not just
# voice_queue, so a link can't talk over a stinger; the cost is that a chatty
# persona skips some jingles and runs slightly under the configured ratio.

# JINGLES & STATION ID — rotate a jingle in every N tracks.
#
# CRITICAL: this rotate MUST sit here, on the raw pre-cross / pre-duck music
# source. `rotate` is track_sensitive and only advances at a track boundary of
# the source it is playing, and `cross` and the `smooth_add` layers present
# their output as ONE never-ending track, so a rotate above them plays a single
# jingle at startup and is stuck on music forever. music_meta is captured ABOVE
# this, so jingles never reach now-playing. An empty jingles.m3u is fine (rotate
# skips an unavailable source, and the slot it skipped airs at the first seam
# after a list returns); jingle_ratio 0 = jingles OFF (#997), the rotate is not
# built at all.
#
# The file is the ON-AIR SHOW's list (#2367): the controller rewrites it from a
# show's jingle list when the show changes, so the rotate needs a reload that
# takes effect at the next stinger. A playlist draws its next clip as the one on
# air ends and holds it as its current request, apart from its queue, and
# reload() empties only the queue (stdlib playlist.liq): measured on 2.4.6, a
# reload between stingers aired the old list's prepared clip next, and the new
# list only one stinger later — at the default ratio, the incoming show's first
# and often only stinger. So the playlist sits in a source.dynamic slot, as the
# fallback's does (#1925): between stingers `jingles.reload` commits a fresh
# instance, which drops what the old one prepared; while a rotate stinger is on
# air it reloads in place, which plays that stinger to its end and draws the
# next from the new list (measured). `skip` is no substitute: measured, it aired
# the prepared clip at zero length, and cut a stinger on air.
#
# The instances do not watch jingles.m3u: radio.liq watches it once (below) as
# the backup for a write whose reload never came, and reloads in place only
# contents no reload has read yet. register_server_commands=false: every
# instance would register jingles.skip/next/uri again; radio.liq registers
# `jingles.reload` itself, only here, so a mixer without the rotate still
# answers "unknown command", which is how the controller knows there is none.
#
# True while a rotate jingle is on air: set where it reaches the source cross
# reads (below the jingle_now switch), released as the playlist starts its next
# clip or any other track starts there. The rotate's gate holds open for it.
rotate_jingle_on_air = ref(false)

# INSIDE A BLEND (#2799): true while the track on air ends at a rendered blend's
# seam: the outgoing song, cut early into its clip, and the clip (or a Stem
# Beats lead and entry), whose song resumes at its cue-in. All of them carry
# `liq_clip_lead`, and nothing else does. A jingle at that change would stop a
# song and resume it partway in, so both gates below stay shut and the jingle
# takes the first change after the blend. Set where cross reads, like the flag
# above, so a gate asked at a change still sees the track that is ending.
# With the music starved the blend is broken already, and a press may air.
clip_seam_ahead = ref(false)
def inside_blend() = clip_seam_ahead() and not music_starved() end
music =
  if jingle_ratio() > 0 then
    jingles_m3u = "#{state_dir}/jingles.m3u"
    def read_jingles_m3u() =
      try
        file.contents(jingles_m3u)
      catch err do
        log(label="subwave", "jingles.m3u unreadable (#{err})")
        ""
      end
    end
    def make_jingles_playlist() =
      p = playlist(
        id="jingles",
        register_server_commands=false,
        reload_mode="never",
        mode="randomize",
        jingles_m3u
      )
      # The playlist starts its next clip in the frame that ends the one on air,
      # and this hook runs inside that frame, before the gate below sees its
      # track mark. Re-checked at the mark, a closed gate dropped the rest of the
      # frame, the next clip's head and metadata with it, so that clip later
      # aired under the previous one's name and length. On each instance, so the
      # slot changes nothing about when it runs.
      p.on_track(synchronous=true, fun (_) -> rotate_jingle_on_air := false)
      p
    end
    jingles_playlist = ref(make_jingles_playlist())
    pending_jingles_playlist = ref(null)
    # self_sync=false: a playlist never drives its own clock.
    jingles = source.dynamic(
      id="jingles_slot",
      self_sync=false,
      init=jingles_playlist(),
      # The clock thread calls this, while only the server thread below stores a
      # source; clearing only what was taken never drops one stored meanwhile.
      fun () -> begin
        next = pending_jingles_playlist()
        if null.defined(next) then pending_jingles_playlist := null end
        next
      end
    )
    # What the last reload read. The watch below skips a write this already
    # holds; `jingles.reload` always reloads.
    jingles_m3u_loaded = ref(read_jingles_m3u())
    server.register(
      namespace="jingles",
      "reload",
      description="Reload jingles.m3u; between stingers, a fresh playlist replaces the one holding a prepared clip",
      usage="reload",
      fun (_) -> begin
        jingles_m3u_loaded := read_jingles_m3u()
        if rotate_jingle_on_air() then
          jingles_playlist().reload()
        else
          fresh = make_jingles_playlist()
          jingles_playlist := fresh
          # The prepared source carries the activation the slot releases when it
          # replaces it, which shuts the old instance and its request down.
          pending_jingles_playlist := jingles.prepare(fresh)
          # Commit now: the slot takes a prepared source only when asked whether
          # it is ready, and the rotate asks only when a stinger is due.
          ignore(jingles.is_ready())
        end
        "OK"
      end
    )
    # The backup for a write whose `jingles.reload` never arrived: reload in
    # place, as the playlist's own watch did. Settled like the stdlib's watch.
    # Only the server thread replaces the instance. Never raises.
    jingles_watch_scheduled = ref(false)
    def jingles_m3u_changed() =
      if not jingles_watch_scheduled() then
        jingles_watch_scheduled := true
        thread.run(delay=0.5, fun () -> begin
          jingles_watch_scheduled := false
          contents = read_jingles_m3u()
          if contents != jingles_m3u_loaded() then
            jingles_m3u_loaded := contents
            try
              jingles_playlist().reload()
            catch err do
              log(label="subwave", "jingles.m3u watch reload failed (#{err})")
            end
          end
        end)
      end
    end
    try
      if file.exists(jingles_m3u) then ignore(file.watch(jingles_m3u, jingles_m3u_changed)) end
    catch err do
      log(label="subwave", "jingles.m3u is not watched (#{err}); only jingles.reload re-reads it")
    end
    # Unavailable while a bed is on air (can't split a bed from its song), inside
    # a rendered blend (can't split the song its clip opens), while
    # a voice clip is on air (can't hand a stinger over the DJ), and while the
    # music chain is starved (can't serve stingers forever over dead air).
    #
    # The gate decides only whether a clip may START. Checked on every frame
    # (the default), a voice clip or bed that began mid-stinger made the source
    # unavailable, and the rotate left the clip there and played the rest at a
    # later turn. track_sensitive holds an open gate while it is true, so it is
    # true only for the clip on air: an open verdict must not outlive its clip,
    # nor be re-checked at the clip's own end (the release above).
    #
    # Except for the starve guard. Served back to back, the next clip is chosen
    # in the same cycle the last one ends, on that cycle's verdict, which the
    # flag had held; so with no music to turn to, a held gate was never asked
    # again and the rotate served stingers forever over a latched starve (#1300
    # bug 7, measured on the baked image). Once it latches the gate is asked
    # every cycle again, as before, and cuts the clip on air.
    jingles = source.available(jingles, track_sensitive={rotate_jingle_on_air() and not music_starved()}, {
      not bed_on_air() and not pause_talk_on_air() and not mic_hold_on_air() and not mic_over_on_air() and not jingle_now_on_air() and
      not inside_blend() and time() > voice_until() and not music_starved()
    })
    # Mark a stinger for dj_transition's JINGLE SEAMS rule, and as the rotate's
    # own for the gate's flag. music_meta is captured above this rotate, so the
    # keys never reach now-playing.
    jingles = metadata.map(
      update=true,
      fun (_) -> [("subwave_jingle", "true"), ("subwave_jingle_rotate", "true")],
      jingles
    )
    rotate(weights=[1, jingle_ratio()], [jingles, music])
  else
    music
  end

# Manual presses wrap the automatic rotate so they win the next SAFE boundary,
# even when dj_queue already holds tracks or the rotate is due. While speech or
# a bed is live, or inside a rendered blend, the press is not chosen but the
# request remains queued.
#
# The gate is the switch's own predicate, which track_sensitive=true asks only
# when choosing at a track boundary, so a press that started plays to its end.
# As a source.available gate it was asked on every frame: a bed pre-started at
# the boundary the press won, or a DJ clip, closed it mid-clip and the fallback
# left the clip, to play the rest at a later boundary. Measured on 2.4.6: a 14s
# announcement aired 10s, two songs played, then its last 4s.
#
# The same mark as the rotate's jingles. Every jingle arrives here when the
# controller owns the rotate (#1619), so this one covers both kinds.
jingle_now = metadata.map(update=true, fun (_) -> [("subwave_jingle", "true")], jingle_now_queue)
music = switch(
  id="music_with_jingle_now",
  track_sensitive=true,
  [
    ({not bed_on_air() and not pause_talk_on_air() and not mic_hold_on_air() and not mic_over_on_air() and not inside_blend() and time() > voice_until()}, jingle_now),
    ({true}, music)
  ]
)
# A jingle on air also means the playlist has moved past its last track.
music.on_track(synchronous=true, fun (m) -> if m["subwave_jingle"] == "true" then auto_on_air := false end)
# Holds the rotate's gate open for the clip on air (see the rotate). Set where a
# clip is chosen, never on the playlist, which starts its next clip as this one
# ends. Every other track releases it, a press included.
music.on_track(synchronous=true, fun (m) -> rotate_jingle_on_air := m["subwave_jingle_rotate"] == "true")
music.on_track(synchronous=true, fun (m) -> clip_seam_ahead := m["liq_clip_lead"] != "")

# JINGLE MARKER — announce each jingle to the controller (#997): jingles are
# otherwise invisible to it and play outside its airVoice serialiser. Written at
# FEED time — the jingle turns audible ~crossfade_duration later — and the
# controller holds its voice chain until start + crossfade + clip length.
#
# ONE writer for both between-song kinds, on the source cross reads, because
# only here does a jingle starting mean it is going on air. (An over-music
# overlay ID never reaches this switch; voice_marker marks it as it airs.) The jingles playlist and
# jingle_now_queue are request sources, and a request source starts its next
# ready request in the frame that ends the current one, firing that request's
# hooks before anything downstream has chosen it. The rotate then takes music
# for jingle_ratio tracks and the clip waits with its hooks already spent:
# measured on 2.4.6, the playlist's own hook marked each rotate jingle at the
# END of the one before, ~N tracks early, and its real airing wrote nothing.
# Below music_meta, so an uploaded clip's retained ID3 tags never reach
# now-playing.json or the ICY title.
#
# BACK TO BACK: cross reads ahead of the air in bursts, taking a jingle shorter
# than the crossfade whole and then the head of whatever follows, so a second
# jingle can be fed milliseconds after the first while it airs only once the
# first has ended. Stamped at its own feed, its window closed early by about the
# first one's length (the DJ could talk over its tail), and the first one's
# marker was overwritten before anything could read it. So each marker also
# carries `queuedSec`, how long the clip waits behind the jingles fed before it
# since the last other track, worked out here where the feed order is known:
# each starts at the later of its own feed and the end of the one before. Only
# a jingle shorter than the crossfade holds back the next one: a longer one is
# read at the pace it airs, so whatever follows is fed as its last crossfade's
# worth is buffered, the distance the controller's window already pads for.
# 0. when it waits for nothing; an unmeasured length (jingle_duration 0.) adds
# nothing, which is the window an older mixer gave.
#
# The bookkeeping runs on the streaming thread, so it is in feed order. The
# write needs request.duration and file I/O, so it runs off that thread with
# everything it needs captured, and stands down once a later jingle has been
# fed: async tasks run on several threads, and the first of a burst landing
# last would leave its own, shorter window on disk.
jingle_burst = ref([])
jingle_marker_seq = ref(0)

def jingle_queued_sec(fed_at, ahead) =
  def ends(clear, j) =
    dur = jingle_duration(fst(j))
    if dur < crossfade_duration() then max(clear, snd(j)) + dur else 0. end
  end
  max(0., list.fold(ends, 0., ahead) - fed_at)
end

def write_jingle_marker(seq, fname, fed_at, ahead) =
  dur = jingle_duration(fname)
  queued = jingle_queued_sec(fed_at, ahead)
  if seq == jingle_marker_seq() then
    try
      file.write(
        data=json.stringify(compact=true, {
          filename = fname,
          durationSec = dur,
          startedAt = fed_at,
          queuedSec = queued
        }),
        atomic=true,
        temp_dir=jingle_tmp_dir,
        "#{state_dir}/jingle-playing.json"
      )
    catch err do
      log(label="subwave", "jingle marker write failed for #{fname} (#{err})")
    end
  end
end

music.on_track(synchronous=true, fun (m) ->
  if m["subwave_jingle"] == "true" then
    fname = m["filename"]
    fed_at = time()
    ahead = jingle_burst()
    # Only an unbroken run of jingles grows it; eight is past any real burst.
    kept = if list.length(ahead) < 8 then ahead else list.tl(ahead) end
    jingle_burst := [...kept, (fname, fed_at)]
    jingle_marker_seq := jingle_marker_seq() + 1
    seq = jingle_marker_seq()
    thread.run(fast=false, fun () -> write_jingle_marker(seq, fname, fed_at, ahead))
  else
    jingle_burst := []
  end
)

# Per-track loudness normalisation: the controller stamps `liq_amplify`
# ("<n> dB") on any track with a measured LUFS. BEFORE the cross so each track
# carries its own gain into the crossfade, and AFTER the music_meta capture.
music = amplify(override="liq_amplify", 1., music)

# HOT MIX SEAMS — the tempo stretch (DJ Hot Mix). One
# soundtouch on the music chain, BEFORE cross: inside the transition it is
# refused ("may control its own latency"), and the incoming track has to stay
# stretched after the transition anyway, while it glides back to its own tempo.
# Built only while liquidsoap_hotmix.txt says "true": at 1.0 it is not
# byte-identical (rounding of a few LSB, fx-render-test.sh hmbypass), and an
# upgrade must be.
#
# The factor is per track, from the stamps the controller planned for the pair:
#   start (B): liq_mix_tempo for liq_mix_hold s, then a linear glide to 1 over
#              liq_mix_glide s. Applied only when the previous track's
#              liq_mix_out names this track's liq_mix_in, so a jingle or a
#              coast track between A and B leaves B at its own tempo.
#   end (A, split seams): from liq_mix_end_from s, a linear ramp to
#              liq_mix_end_tempo over liq_mix_end_ramp s, then held.
# Every time is OUTPUT seconds since the track started: soundtouch reads its
# input ahead in chunks, so input time ran early and a glide meant to last 16 s
# finished in 6.5 (measured). The controller computes each track's output
# timeline with the same rule, so B lands on A's beat (within ~5 ms, measured).
def hot_mix_tempo(s) =
  cur = ref([])
  prev_out = ref("")
  start_ok = ref(false)
  t0 = ref(0.)
  now = ref(0.)
  def num(m, k, dflt) = float_of_string(default=dflt, m[k]) end
  def tempo() =
    m = cur()
    e = now() - t0()
    r = if start_ok() then num(m, "liq_mix_tempo", 1.) else 1. end
    hold = num(m, "liq_mix_hold", 0.)
    glide = num(m, "liq_mix_glide", 0.)
    q = num(m, "liq_mix_end_tempo", 1.)
    from = num(m, "liq_mix_end_from", -1.)
    ramp = num(m, "liq_mix_end_ramp", 0.)
    f =
      if r != 1. and e < hold then r
      elsif r != 1. and glide > 0. and e < hold + glide then r + (1. - r) * (e - hold) / glide
      elsif q != 1. and from >= 0. and e >= from then
        if ramp > 0. and e < from + ramp then 1. + (q - 1.) * (e - from) / ramp else q end
      else 1. end
    if f < 0.85 or f > 1.15 then 1. else f end
  end
  s.on_track(synchronous=true, fun (m) -> begin
    start_ok := (m["liq_mix_in"] != "" and m["liq_mix_in"] == prev_out())
    prev_out := m["liq_mix_out"]
    cur := m
    t0 := now()
  end)
  st = soundtouch(tempo=tempo, s)
  # The clock is the audio the stretch has PRODUCED, counted a frame at a
  # time: st.time() follows the stream clock, which cross re-syncs after it
  # reads a transition's opening in one burst, so it jumped 15.8 s at the end
  # of every Hot Mix overlap and the glide back to tempo never ran (measured
  # on air). A frame's slack at a track mark costs a tempo error times
  # a frame, well under a millisecond.
  st.on_frame(before=false, synchronous=true, fun () -> now := now() + frame.duration())
  st
end
music = if hot_mix_stretch() then hot_mix_tempo(music) else music end

# persist_override=true (2.4): with the new default the liq_cross_duration
# override is reset before it sizes the stamped track's own end-of-track buffer
# (fx-render-test.sh xdur: a stamped 12 renders 86s without persist, 78s with).
# The flip side is that a stamp lingers over later UNstamped tracks, so the
# controller stamps every track it annotates.
#
# The cross_stamps rewrite (see CROSS STAMPS above dj_transition) runs right
# here, on the source cross reads, and below every on_metadata consumer, so
# now-playing and the ICY title never see the rewritten keys.
# FADE OUT NOW (S7, POST /dj/fade). The operator ends the track on air with a
# fade instead of skip's hard cut. `fade_out <seconds>` (below, beside `skip`)
# starts a linear ramp to silence on the music bus, and when it reaches zero the
# mixer skips the track itself, so the next one starts as the fade ends. The
# mixer owns the timing; the controller only asks.
#
# The gain rides the music bus where it enters the first duck, as a per-frame
# track.audio.amplify gain (never a source-level wrapper, the 2^depth walk rule):
# music and bed fade, the voice, link and effect layers do not, so a host
# talking over the fade keeps talking. It reads refs and the clock only.
#
# The skip that ends a fade takes NO crossfade. A skip hands `cross` an ordinary
# transition whose outgoing side is the faded track's own buffered tail, and the
# bus gain is downstream of `cross`, so resetting it at the skip brought that
# tail back at full level for the length of the crossfade (measured live on
# 2.4.6: -44.7 dBFS at the end of the ramp, then -26 dBFS of the old track for
# ~5 s). So the delayed skip raises `fade_out_skip_pending`, and the transition
# `cross` asks for next (fade_out_transition, wrapping dj_transition) answers
# with the incoming track alone and puts the gain back to 1, on the streaming
# thread, at the seam itself. Nothing else is built for that seam.
#
# An operator skip while a fade runs is that same hard switch (fade_out_skip,
# beside the `skip` command), never a crossfade that brings the faded track
# back up. Every new item on music_meta (on_meta), unless that skip is still
# pending, and idle_on and stream_off cancel a fade in progress, and the generation stops a
# delayed skip from cutting the track after the one it was meant for (an
# operator skip mid-fade, a pause). If no seam follows the skip (nothing ready), a safety net
# puts the gain back after 3 s, so the dead-air guard below is never muted. The
# controller refuses a fade that would still be running when the track's own
# crossfade starts, so a natural next track never cancels the ramp half-way.
fade_out_start = ref(-1.)
fade_out_dur = ref(0.)
fade_out_gen = ref(0)
fade_out_skip_pending = ref(false)

def fade_out_gain() =
  start = fade_out_start()
  if start < 0. then
    1.
  else
    g = 1. - (time() - start) / fade_out_dur()
    if g < 0. then 0. elsif g > 1. then 1. else g end
  end
end

def cancel_fade_out() =
  fade_out_gen := fade_out_gen() + 1
  fade_out_skip_pending := false
  fade_out_start := -1.
end

# on_meta: something new reached the music chain, so whatever a fade was ending
# is over; but not while a fade's own skip waits for its seam, which resets the
# gain itself. A function, so on_meta keeps one branch per kind of item.
def fade_out_on_new_item() =
  if not fade_out_skip_pending() then cancel_fade_out() end
end

# The seam after a fade's own skip: the incoming track alone, no tail.
def fade_out_transition(a, b) =
  if fade_out_skip_pending() then
    fade_out_skip_pending := false
    fade_out_start := -1.
    log("Fade out: hard switch to the next track, no crossfade")
    (b.source : source)
  else
    dj_transition(a, b)
  end
end

music = metadata.map(update=true, strip=true, fun(m) -> cross_stamps(grid=verified_grid_cross(m), m), music)
music = cross(
  duration=crossfade_duration(),
  persist_override=true,
  # dj_transition, except the seam after a fade's own skip (FADE OUT NOW above).
  fade_out_transition,
  music
)

# Metadata crossing this point follows the actual audio through cross's buffer.
# Companion events are published here rather than from the pre-cross capture.
flow_output = music
# source.time follows the shared clock even when idle_gate stops pulling this
# branch. Count emitted frames instead, so a pause cannot move the windows.
flow_output.on_frame(synchronous=true, fun() -> flow_clock := flow_clock() + frame.duration())
flow_output.on_metadata(synchronous=true, fun(m) -> begin
  occurrence = m["subwave_flow"]
  index = int_of_string(default=0, m["subwave_flow_index"])
  if occurrence != "" and index == 0 and flow_started_id() != occurrence then
    # A long trailing window can outlast the previous Flow's final member.
    if flow_origin() >= 0. then
      flow_trailing_until := list.fold(fun(until, offset) ->
        if flow_clock() >= flow_origin() + offset then max(until, flow_origin() + offset + flow_after()) else until end,
        flow_trailing_until(), flow_offsets())
    end
    flow_started_id := occurrence
    flow_origin := flow_clock()
    legacy_buffer = float_of_string(default=5., m["subwave_flow_buffer"])
    flow_before := float_of_string(default=legacy_buffer, m["subwave_flow_before"])
    flow_after := float_of_string(default=legacy_buffer, m["subwave_flow_after"])
    count = int_of_string(default=2, m["subwave_flow_count"])
    flow_offsets := list.map(fun(i) -> float_of_string(default=1e12, m["subwave_flow_#{i}_offset"]), list.init(count - 1, fun(i) -> i + 1))
    if flow_pending_id() == occurrence then
      flow_pending_id := ""
      flow_pending_rid := -1
    end
    flow_output_id := occurrence
  elsif occurrence == "" then
    flow_output_id := ""
    # A skip/failure can end the group before future joins ever occur.
    flow_offsets := list.filter(fun(offset) -> flow_clock() >= flow_origin() + offset, flow_offsets())
  end
end)

# DJ VOICE — TTS clips dropped as paths into say.txt / intro.txt.
# voice_queue = solo voice (heavy duck: station IDs, hourly, request
# back-announce); intro_queue = talk-over links (light duck).
voice_queue = request.queue(id="voice_queue")
intro_queue = request.queue(id="intro_queue")

# Gates that remain meaningful DURING an overlay, rechecked on every audio
# frame because idle/off-air freezes audio while wall-clock holds expire. This
# runs on the streaming thread, so it reads refs and queues only, never a file.
# A manual press is not here: it waits for a track boundary and for the
# voice_until this ID set, so it can never meet the ID mid-clip, and cutting
# the ID for it would only lose the ID. Presses and the handoff files are
# checked once, when the offer is consumed (jingle_overlay_safe, below).
def jingle_overlay_live_safe() =
  not programme_paused() and not music_starved() and
  source.is_ready(music_meta) and not bed_on_air() and not pause_talk_on_air() and not mic_hold_on_air() and not mic_over_on_air() and
  source.remaining(voice_queue) <= 0. and list.length(voice_queue.queue()) == 0
end

# One generation for BOTH the lead-in and ID, including requests already
# prefetched out of queue(). Cancellation is permanent, even on same-song
# resume. Ordinary DJ intros carry no generation and keep their usual path.
jingle_overlay_epoch = ref(0)
intro_overlay_metadata = ref([])

def cancel_jingle_overlay() =
  jingle_overlay_epoch := jingle_overlay_epoch() + 1
end

def jingle_overlay_valid(epoch, song_stamp) =
  epoch == "#{jingle_overlay_epoch()}" and
  song_stamp == "#{overlay_music_timestamp()}" and jingle_overlay_live_safe()
end

intro_queue.on_metadata(synchronous=true, fun(m) -> intro_overlay_metadata := m)

def intro_overlay_gain() =
  m = intro_overlay_metadata()
  if m["subwave_jingle_overlay"] != "true" then
    1.
  elsif jingle_overlay_valid(m["subwave_overlay_epoch"], m["subwave_overlay_track_at"]) then
    1.
  else
    if m["subwave_overlay_epoch"] == "#{jingle_overlay_epoch()}" then
      cancel_jingle_overlay()
    end
    # Skip only from the audio pull for this annotated request. A background
    # poll using last metadata could skip a following ordinary DJ intro after
    # the cancelled request ended but before that intro emitted its metadata.
    intro_queue.skip()
    intro_overlay_metadata := []
    0.
  end
end

def pause_voice_delivery_id(uri) =
  matches = string.extract(pattern="subwave_pause_delivery=\\\"([^\\\"]+)\\\"", uri)
  list.assoc(default="", 1, matches)
end

# The acceptance marker closes the controller-restart interval between removing
# say.txt and the voice's on_metadata. It is written only AFTER voice_queue.push
# returns, so "accepted" means this live mixer owns the stable delivery id.
# One writer (poll_voice), one temp dir. A failure is logged and degrades to the
# older mixer's stable-id/start-marker compatibility path.
def write_pause_voice_accepted(uri) =
  delivery_id = pause_voice_delivery_id(uri)
  if delivery_id != "" then
    try
      file.write(
        data=json.stringify(compact=true, {
          deliveryId = delivery_id,
          acceptedAt = time()
        }),
        atomic=true,
        temp_dir=pause_voice_accept_tmp_dir,
        "#{state_dir}/pause-talk-voice-accepted.json"
      )
    catch err do
      log(label="subwave", "pause voice acceptance marker failed (#{err})")
    end
  end
end

# AIR-TIME MARKER (#1382). on_metadata fires as the clip starts feeding, so
# `startedAt` IS the live-edge moment the words begin (the clock
# now-playing.json is stamped on); handoff time runs 0.5s of poll plus the queue
# and duck ramp ahead of it. The controller matches it back via `subwave_voice`,
# the id stamped into the clip's annotate: URI, which also filters out the silent
# lead-in. Like jingle-playing.json, the file is never deleted and the controller
# dedupes on a value it carries, not on the file's existence.
def voice_marker(channel, tmp_dir) =
  fun (m) ->
    begin
      voice_id = m["subwave_voice"]
      if voice_id != "" and (m["subwave_jingle_overlay"] != "true" or
        jingle_overlay_valid(m["subwave_overlay_epoch"], m["subwave_overlay_track_at"])) then
        # ONE clock read for both jobs, taken before either: re-reading time()
        # after the work below would skew the live-edge stamp.
        now = time()
        fname = m["filename"]

        # The marker goes out FIRST. Arming the jingle gate needs
        # request.duration, which can raise on an unreadable/empty filename; if
        # that ran first a raise would cost the marker entirely, and since the
        # file is never deleted awaitVoiceAir would burn its full 20s timeout
        # against the PREVIOUS clip's voiceId instead of degrading at once. And
        # a marker that cannot be written must not cost the gate below.
        try
          file.write(
            data=json.stringify(compact=true, {
              voiceId = voice_id,
              channel = channel,
              filename = fname,
              startedAt = now
            }),
            atomic=true,
            temp_dir=tmp_dir,
            "#{state_dir}/voice-playing.json"
          )
        catch err do
          log(label="subwave", "voice marker failed (#{err})")
        end

        # Dedicated durable start acknowledgement for a pause voice. The
        # generic marker above may be overwritten by later speech before a
        # controller restarts; this one changes only on the next pause delivery.
        pause_delivery_id = m["subwave_pause_delivery"]
        if pause_delivery_id != "" then
          try
            file.write(
              data=json.stringify(compact=true, {
                deliveryId = pause_delivery_id,
                startedAt = now
              }),
              atomic=true,
              temp_dir=pause_voice_start_tmp_dir,
              "#{state_dir}/pause-talk-voice-started.json"
            )
          catch err do
            log(label="subwave", "pause voice start marker failed (#{err})")
          end
        end

        # Arm the jingle gate (see voice_until above). request.duration is
        # expensive, but this hook is synchronous=false so it runs off the
        # streaming thread. Two bounds: the 30s fallback covers a clip that
        # cannot be measured, the 120s cap one that measures wrong. An over-long
        # deadline silently starves the rotate. Never shortened: the two voice
        # channels share the gate, and a short clip starting on one under a
        # longer clip on the other would open it while the longer one speaks.
        dur =
          try
            null.get(default=30., request.duration(fname))
          catch err do
            log(
              label="subwave",
              "voice duration unavailable for #{fname} (#{err}); jingle gate falls back to 30s"
            )
            30.
          end
        voice_until := max(voice_until(), now + min(dur, VOICE_GATE_MAX_SEC) + 2.)
        # The second writer of jingle-playing.json (the first is the JINGLE
        # MARKER on the switch's output). An overlay never reaches that switch,
        # and intro_queue sits directly under its duck, so this hook fires as
        # the ID airs. Its duration is jingle_duration's, 0. when unmeasured,
        # never this hook's 30s gate fallback: the controller reads 0. as
        # "measure it yourself".
        if m["subwave_jingle_overlay"] == "true" then
          try
            file.write(
              data=json.stringify(compact=true, {
                filename = fname,
                startedAt = now,
                durationSec = jingle_duration(fname),
                placement = "over"
              }),
              atomic=true,
              temp_dir=jingle_overlay_tmp_dir,
              "#{state_dir}/jingle-playing.json"
            )
          catch err do
            log(label="subwave", "overlay jingle marker failed (#{err})")
          end
        end
      end
    end
end

# synchronous=false: this does file I/O and must not sit on the streaming thread.
voice_queue.on_metadata(synchronous=false, voice_marker("say", voice_tmp_dir))
intro_queue.on_metadata(synchronous=false, voice_marker("intro", intro_tmp_dir))

# Sound-effects channel — short pre-rendered stingers the DJ agent plays UNDER
# its voice, path written into sfx.txt (broadcast/sfx.ts + queue.playSfx). Not
# mic-chained: the audio is already produced.
sfx_queue = request.queue(id="sfx_queue")

# Let already-started clips and their duck recovery finish before admitting
# the Flow. Once pending is set, the pollers cannot start another clip.
thread.run(every=0.2, fun() -> begin
  clear = time() > voice_until() and
    source.remaining(voice_queue) <= 0. and list.length(voice_queue.queue()) == 0 and
    source.remaining(intro_queue) <= 0. and list.length(intro_queue.queue()) == 0 and
    source.remaining(sfx_queue) <= 0. and list.length(sfx_queue.queue()) == 0
  if not clear then flow_last_busy := time() end
  flow_entry_clear := clear and time() >= flow_last_busy() + 1.2
  if music_starved() and not source.is_ready(flow_output) and flow_output_id() != "" then
    flow_output_id := ""
    flow_origin := -1.
  end
end)

# Silent lead-in clip, pushed immediately before each speech file: smooth_add
# ducks over the silence so the dip completes BEFORE the DJ's first word.
# request.queue plays the two pushes gaplessly. A clip annotated
# subwave_no_leadin="true" queues behind one already playing (an exchange
# continuation line): the duck is down, so its lead-in would be dead air.
leadin_path = "/sounds/leadin.wav"
has_leadin = file.exists(leadin_path)
if has_leadin then
  log("Voice lead-in enabled: #{leadin_path}")
else
  log("No #{leadin_path} — DJ voice will duck without a pre-roll lead-in")
end

def flow_channel_fits(channel_empty, clip_sec, padding) =
  flow_fits(if clip_sec > 0. then clip_sec + padding else 0. end) and
  (flow_origin() < 0. or list.for_all(fun(offset) -> flow_clock() >= flow_origin() + offset + flow_after(), flow_offsets()) or
   channel_empty)
end

take_say = take_handoff("say.txt")
def poll_voice() =
  if file.exists("#{state_dir}/say.txt") then
    clip_sec = jingle_duration(string.trim(file.contents("#{state_dir}/say.txt")))
    if flow_channel_fits(source.remaining(voice_queue) <= 0. and list.length(voice_queue.queue()) == 0, clip_sec, 3.) then
      contents = take_say()
      if contents != "" then
        log("DJ says: #{contents}")
        if has_leadin and not string.contains(substring='subwave_no_leadin="true"', contents) then
          ignore(voice_queue.push(request.create(leadin_path)))
        end
        ignore(voice_queue.push(request.create(contents)))
        write_pause_voice_accepted(contents)
      end
    end
  end
end
thread.run(every=0.5, handoff_poll("say.txt", poll_voice))

# The offer and the poll share the final safety gate. A press or voice that
# wins the race costs the optional ID, never its slot. Do not use is_ready on
# voice queues: it latches true after their first push (see voice_until).
def jingle_overlay_safe() =
  jingle_overlay_live_safe() and not jingle_now_on_air() and
  list.length(jingle_now_queue.queue()) == 0 and
  not file.exists("#{state_dir}/say.txt") and not file.exists("#{state_dir}/intro.txt") and
  not file.exists("#{state_dir}/jingle-now.txt") and time() > voice_until() and
  source.remaining(intro_queue) <= 0. and list.length(intro_queue.queue()) == 0
end

take_intro = take_handoff("intro.txt")
def poll_intro() =
  if file.exists("#{state_dir}/intro.txt") then
    clip_sec = jingle_duration(string.trim(file.contents("#{state_dir}/intro.txt")))
    if flow_channel_fits(source.remaining(intro_queue) <= 0. and list.length(intro_queue.queue()) == 0, clip_sec, 3.) then
      contents = take_intro()

      overlay = string.contains(substring='subwave_jingle_overlay="true"', contents)
      song_stamp = list.assoc(default="", 1, string.extract(pattern="subwave_overlay_track_at=\\\"([0-9]+)\\\"", contents))
      if contents != "" and (not overlay or (
        jingle_ratio() == 0 and jingle_overlay_safe() and
        song_stamp == "#{overlay_music_timestamp()}"
      )) then
        # Protect the lead-in until voice_marker installs the measured deadline.
        # Same 2s poll/duck slack as the clip marker above.
        if overlay then
          voice_until := max(voice_until(), time() + 2.)
          cancel_jingle_overlay()
        end
        epoch = "#{jingle_overlay_epoch()}"
        contents = if overlay then
          string.replace(pattern="^annotate:", fun(_) -> "annotate:subwave_overlay_epoch=\"#{epoch}\",", contents)
        else contents end
        log("DJ talk-over: #{contents}")
        if has_leadin and not string.contains(substring='subwave_no_leadin="true"', contents) then
          leadin = if overlay then "annotate:subwave_jingle_overlay=\"true\",subwave_overlay_epoch=\"#{epoch}\",subwave_overlay_track_at=\"#{song_stamp}\":#{leadin_path}" else leadin_path end
          ignore(intro_queue.push(request.create(leadin)))
        end
        ignore(intro_queue.push(request.create(contents)))
      end
    end
  end
end
thread.run(every=0.5, handoff_poll("intro.txt", poll_intro))

take_sfx = take_handoff("sfx.txt")
def poll_sfx() =
  if file.exists("#{state_dir}/sfx.txt") then
    clip_sec = jingle_duration(string.trim(file.contents("#{state_dir}/sfx.txt")))
    if flow_channel_fits(source.remaining(sfx_queue) <= 0. and list.length(sfx_queue.queue()) == 0, clip_sec, 1.) then
      contents = take_sfx()

      if contents != "" then
        log("DJ sound effect: #{contents}")
        # No lead-in: a stinger must start promptly to land under the voice.
        ignore(sfx_queue.push(request.create(contents)))
      end
    end
  end
end
thread.run(every=0.5, handoff_poll("sfx.txt", poll_sfx))

# MIC CHAIN — broadcast-style processing on both voice channels (numbers tuned
# for an en_GB-alan-medium-ish voice).
#
# A FUNCTION, not a shared chain variable, so each call instantiates fresh
# operator nodes; reuse hits "Early computation of source content-type". An
# 80 Hz HPF + 3 kHz presence shelf are missing for the same error on
# request.queue sources.
def mic_chain(s) =
  # Fast attack, gentle ratio: tames TTS peaks without pumping.
  s = compress(
    attack=5.0,
    release=120.0,
    threshold=-18.0,
    ratio=4.0,
    knee=2.0,
    gain=7.0,
    s
  )
  # Makeup so the voice sits clearly above the ducked music bed. override=null:
  # the clip still carries its liq_amplify here, and the default override would
  # swap the makeup for that gain: a -6 dB clip aired 12.4 dB down, and levelled
  # takes came out as far apart as they went in, the other way round.
  s = amplify(override=null, 1.4, s)
  # No slap echo here: with the compressor's makeup gain it lifted the TTS noise
  # floor into an audible wash behind station IDs. The voice stays dry.
  s
end

# Edge fade-IN per clip: some engines cut the audio hard at the boundary and the
# compressor's makeup gain turns that edge into a tick. Runs BEFORE
# amplify/mic_chain so the compressor never sees the raw edge.
#
# fade.in ONLY — on a request.queue source this build doesn't know the remaining
# time, so fade.out treats the WHOLE clip as inside the fade zone and multiplies
# it to silence. Tail clicks must be faded at WAV-render time instead.
def edge_fade(s) =
  fade.in(duration=0.04, s)
end

# STOP SPEECH (#2759, POST /dj/speech/stop): the operator fades out the clip on
# air and the music comes back up. One gain on both speech layers, after the mic
# chain so the compressor can't lift the tail back up: 1 except while a stop
# runs, when it ramps to 0 and holds there until the `speech_stop` command has
# dropped the clips. It rides each layer's own duck (`special_gain`, DUCKING
# below), so it adds no source to the chain. Its own gain, never fade.out
# (edge_fade, above). The clock is the wall's, as the operator fade's is.
SPEECH_STOP_FADE_SEC = 0.3
speech_stop_at = ref(-1.)

def speech_stop_gain() =
  if speech_stop_at() < 0. then
    1.
  else
    max(0., 1. - (time() - speech_stop_at()) / SPEECH_STOP_FADE_SEC)
  end
end

# Per-segment voice trim: the controller stamps `liq_amplify` per spoken clip
# (settings.tts.gainDb + audio/tts.ts:voiceGainDb, plus the opt-in clip trim from
# audio/clip-level.ts), the same mechanism as the
# music bus. BEFORE mic_chain so the fixed-threshold compressor sees a levelled
# input; the un-annotated lead-in plays at unity.
voice = mic_chain(amplify(override="liq_amplify", 1., edge_fade(voice_queue)))
intro = mic_chain(amplify(override="liq_amplify", 1., edge_fade(amplify(override=null, intro_overlay_gain, intro_queue))))

# SAFETY — the dead-air guard. `emergency` is an always-ready, non-silent
# single, so the broadcast never has nothing to pull.
#
# POSITION IS LOAD-BEARING (#1300 bug 7). It MUST stay ABOVE the studio-bed
# `add` below AND the three `smooth_add` ducking layers below that. `add` is
# ready whenever ANY input is, so anything mixed into the music chain makes the
# chain look alive while the music is starved and a fallback below the mix can
# only ever select index 0:
#   * the bed is `mksafe(single(...))`, and `mksafe` makes it INFALLIBLE;
#   * the stdlib builds smooth_add as
#       add(normalize=false, [normal, fallback(track_sensitive=false, [special, blank()])])
#     whose inner fallback falls through to `blank()`, so the special leg is
#     always ready regardless of `normal`. smooth_add_track (DUCKING below)
#     builds the same add on tracks.
# Measured: -91.0 dB with the fallback below the ducking, -3.0 dB with it here.
# Do not add a second guard further down "for safety".
#
# It must also stay BELOW `music_meta` and the jingle rotate so now-playing
# metadata and jingle counting are untouched; being above the ducking is what
# lets the DJ talk over the emergency loop exactly as over music.
#
# The fade-in is NOT a debounce and must never become one. track_sensitive=false
# switches the instant `music` reports not-ready, including on brief real gaps
# (cold boot before auto.m3u resolves, a seam where dj_queue and auto_slot
# are both momentarily unready). Delaying the switch is the wrong fix: fire
# immediately and ramp the LEVEL. The music branch keeps the stdlib identity
# transition because coming BACK must be instant.
#
# BOTH fades below are needed; don't delete either. `switch` applies NO
# transition to its FIRST selection (measured on 2.4.5: "Switch to emergency."
# at boot vs "…with transition." after), and boot IS that first selection, so
# `emergency` carries its own one-shot fade — whose default
# track_sensitive=false memoises the ramp to the source's first frame ever,
# right for boot and useless later. The `transitions=` entry covers every later
# switch.
#
# Measured (100 ms RMS): boot -38.5 -> -9.0 dB over 1.0s; mid-run starve
# -32.6 -> -9.0 dB over 1.0s; recovery a single-window step with no ramp.
EMERGENCY_FADE_SEC = 1.0
emergency = single("/sounds/emergency.mp3")
# The `: source` casts drop fade.in's extra methods, which otherwise refuse to
# unify with the plain source the identity transition and `music` child are.
emergency = (fade.in(duration=EMERGENCY_FADE_SEC, emergency) : source)
music =
  fallback(
    id="music_safety",
    track_sensitive=false,
    transitions=[
      fun (_, back_to_music) -> back_to_music,      # identity: instant recovery
      fun (_, to_emergency) ->
        (fade.in(duration=EMERGENCY_FADE_SEC, to_emergency) : source)
    ],
    [music, emergency]
  )

# STUDIO BED — low-level room tone, mixed in BEFORE voice ducking so smooth_add
# ducks it with the music (otherwise it competes with the voice).

bed_path = "/sounds/bed.mp3"

# Disabled: the looping ambient bed was audible under the DJ's voice during
# links. Flip back to `true` to restore it. That is safe for the dead-air guard
# ONLY because the guard sits ABOVE this block, on `music` — `mksafe` makes the
# bed infallible, so this `add` is permanently ready and a guard built from
# `music_bus` would be silently disarmed by this flag (#1300 bug 7).
bed_enabled = false

music_bus =
  if bed_enabled and file.exists(bed_path) then
    log("Loading studio bed from #{bed_path}")
    bed = mksafe(single(id="bed", bed_path))
    add(
      normalize=false,
      weights=[1.0, 0.02],   # bed sits ~34 dB below music — barely there
      [music, bed]
    )
  else
    log("Studio bed off (bed_enabled=#{bed_enabled}) — music plays without a bed")
    music
  end

# DUCKING — gated talkbax. `smooth_add` drops the music to a fixed ratio
# whenever a voice source has signal; three stacked layers, one depth each.
#
# Gated, NOT RMS-keyed: an RMS sidechain follower drove the music bus to -91 dB
# even with voice_queue empty (git f38a9af). smooth_add cares only whether the
# channel has signal.
#
# `duration` is the fade into and out of the duck. It can be gentle on the voice
# layers because each gets a silent lead-in clip pushed ahead of the speech, so
# the dip completes BEFORE the DJ's first word.
#
# Both depths come from liquidsoap_duck_*.txt, read once at startup above, so a
# change needs a mixer restart.
#
# BUILT ON TRACKS (savonet/liquidsoap#5733). `smooth_add_track` is the
# Liquidsoap 2.4.6 stdlib `smooth_add` (libs/extra/audio.liq, the version the
# broadcast image pins) with `normal` as an audio track. Against the stdlib,
# line by line:
#   * signature: `duration` and `p` lose their defaults (every call passes
#     them) and `~clock` is added (below);
#   * `c(fn, s)` = `fade.scale(v, s)` becomes `c(fn)` = `v`, applied by the
#     caller: the special side keeps `fade.scale(c(special_volume), special)`,
#     the normal side is `track.audio.amplify(override=null, c(normal_volume),
#     normal)`, the track form of the same `amplify(override=null, ...)`
#     that `fade.scale` is;
#   * `~special_gain` is added: a second gain on the special side, multiplied
#     into the level its `fade.scale` already applies, so it costs no operator.
#     Stop speech (above) rides it; at its default of 1 nothing changes;
#   * `mkfade(..., normal)` becomes `mkfade(..., clock)`: mkfade reads only
#     `source.time`, the clock's time whatever source it is given;
#   * the final `add(normalize=false, [normal, special])` becomes
#     `track.audio.add(normalize=false, [normal, source.tracks(special).audio])`;
#   * everything else (last_p, the ramps, to_special/to_blank, the
#     track-insensitive fallback with its two transitions falling through to
#     blank()) is unchanged.
# The 2.5 stdlib rewrote the fallback (`on_select`, `to_special({starting})`,
# `x?.ending`); 2.4.6 accepts that form at --check but does not run it as
# 2.5 does, so this follows 2.4.6. Recheck against the stdlib `smooth_add` on
# every Liquidsoap upgrade.
# Why: the stdlib's `fade.scale` and `add` are source-level operators, each a
# muxer over the gain and its input. Every source asks its own `remaining`
# each frame and that walks its whole subgraph, uncached: through the three
# source-level layers and the limiter's muxer the top of the chain walked
# `cross` 16 times a frame, now 4, and the cost of every transition below was
# paid that many times over (live 2.4.6 mixer: plain seams 7.7% of a core,
# now 6.3%; no seam at all 5.7%, now 4.2%; with every gesture on tracks too,
# every seam a sweep 12.7% -> 7.9%, a dissolve 23.9% -> 8.1%). One muxer after
# the third layer puts back music_bus's metadata and track marks. The ducks
# and the dead-air guard render bit-identical.
# Behaviour change, metadata only: the voice, intro and sfx clips' metadata
# and track marks no longer reach the bus (the stdlib `add` relayed them).
# Nothing reads them there: the output strips all metadata (METADATA below).
# Timing only: whether the jingle rotate's first pick after boot is a song or
# a stinger is a race, with this chain and the stdlib's alike (a song first in
# 7 of 24 boots each on 2.4.6). After a song-first boot a song's now-playing
# marker can land at the start of the stinger before it, and with this chain
# scripts/liquidsoap-jingle-swap.py, which timed its swaps from that marker,
# misfired (2 of 12 cases, none with the stdlib's); it now times from the
# stinger. Nothing on air reads that order.
def smooth_add_track(~duration, ~p, ~clock, ~special_gain=fun () -> 1., ~normal, ~special) =
  p = getter.function(p)
  last_p = ref(p())

  def c(fn) =
    def v() =
      fn = fn()
      fn()
    end

    v
  end

  special_volume = ref(fun () -> 0.)
  special_level = c(special_volume)
  special = fade.scale(fun () -> special_level() * special_gain(), special)
  normal_volume = ref(fun () -> 1.)
  normal = track.audio.amplify(override=null, c(normal_volume), normal)

  def to_special(_, special) =
    last_p := p()
    q = 1. - last_p()
    normal_volume := mkfade(start=1., stop=last_p(), duration=duration, clock)
    special_volume := mkfade(stop=q, duration=duration, special)
    special
  end

  def to_blank(special, b) =
    normal_volume := mkfade(start=last_p(), duration=duration, clock)
    special_volume := mkfade(start=1. - last_p(), duration=duration, special)
    sequence([special, b])
  end

  special =
    fallback(
      track_sensitive=false,
      transitions=[to_special, to_blank],
      [special, blank()]
    )

  track.audio.add(normalize=false, [normal, source.tracks(special).audio])
end

bus_tracks = source.tracks(music_bus)
ducked = smooth_add_track(
  duration=0.8,
  # heavy duck: 0.22 (the default) drops the music to ~-13 dB under solo voice
  p={duck_voice()},
  clock=music_bus,
  # Fade out now (above): 1 except while an operator fade runs.
  normal=track.audio.amplify(override=null, fade_out_gain, bus_tracks.audio),
  special_gain=speech_stop_gain,
  special=voice
)

# Light duck on top for talk-over links — leaves the song audible underneath.
radio = smooth_add_track(
  duration=0.8,
  p={duck_intro()},   # 0.30 default, ~-10 dB
  clock=music_bus,
  normal=ducked,
  special_gain=speech_stop_gain,
  special=intro
)

# SFX on top, with a light duck: the programme is held at sfx_duck (~-3 dB)
# while a stinger plays. smooth_add_track plays its special at 1 - p, so at
# this p a stinger left alone airs at 0.3: 10.5 dB under its own file and
# 7.4 dB under the music it sits on (measured, scripts/fx-render-test.sh
# sfxlevel). An operator's press answered ok and was not heard (#1689 raised
# the pre-gain from 0.7 to 1.0, which this still buried). The pre-gain makes
# the 1 - p up, so the stinger airs at its own level; the bus limiter below
# catches the sum's peaks. Change sfx_duck and the pre-gain follows.
sfx_duck = 0.7
sfx_bed = amplify(override=null, 1. / (1. - sfx_duck), sfx_queue)
radio = smooth_add_track(
  duration=0.3,     # snappier than voice — stingers are short, no lead-in clip
  p={sfx_duck},     # ~-3 dB
  clock=music_bus,
  normal=radio,
  special=sfx_bed
)
# LIVE MIC (S20) on top: the DJ's own voice from input.harbor, through the
# same mic_chain as the host's clips. The controller connects only while a
# mic hold is on air or a talk-over is open, so the rest of the time the layer
# is silent and the music is never ducked by it. Built only when the mic is enabled. A small buffer: the
# spike (getsubwave/desktop#25) measured no dropouts at 0.1 s locally, so
# 0.25 s leaves room for a real network's jitter; a source that runs dry is
# simply unready, so a stalled mic never stops the streaming thread.
radio =
  if mic_enabled() then
    live_mic = input.harbor(
      "mic",
      port=MIC_PORT,
      user="source",
      password=mic_password(),
      buffer=0.25,
      max=1.25,
      timeout=2.
    )
    live_mic.on_connect(synchronous=false, fun (_) -> log("live mic: connected"))
    live_mic.on_disconnect(synchronous=false, fun () -> log("live mic: disconnected"))
    # A talk-over leaves the depth the controller named; under a hold the
    # music is silence, so the station's own voice duck is as good as any.
    smooth_add_track(
      duration=0.3,
      p={if mic_over_on_air() then mic_over_duck() else duck_voice() end},
      clock=music_bus,
      normal=radio,
      special=mic_chain(live_mic)
    )
  else
    radio
  end
radio = source(bus_tracks.{audio = radio})

# Neither the jingle rotate nor the emergency dead-air fallback can sit here —
# see the JINGLES and SAFETY blocks above (#1300 bug 7).

# IDLE GATE — silence the programme while nobody is listening. The controller
# flips idle_mode over telnet (idle_on/idle_off): the switch selects
# idle_silence and the chain above stops being pulled, frozen mid-track. Mounts
# STAY UP serving near-silence (contrast stream_off, which tears them down), so
# playback resumes where it froze. Not persisted — a mixer restart comes back
# live and the controller re-asserts idle if the room is still empty.
#
# Off air (stream_off) freezes the chain through this same gate, and the
# keepalive output (OUTPUT, below) goes on pulling it. With no output left the
# clock stopped, and `cross` did not come back from that: after stream_on it
# played out its last buffered crossfade and then served nothing, so
# music_safety looped the emergency file until a mixer restart, while
# music_meta, dj_queue and the starve guard all read healthy (2.4.6, patched
# and stock; scripts/liquidsoap-off-air.py).
#
# ~-86 dB (1-2 LSB at 16-bit) instead of blank(): %ogg(%flac) collapses pure
# digital zeros to SUBFRAME_CONSTANT frames (measured 1.6 kbps, 0 mid-stream
# Ogg pages in 5 s), so libogg buffers ~47 s before flushing a page and
# Icecast's 10 s source-timeout disconnects /stream.flac in a ~51 s loop
# (returning 404 to listeners trying to wake the station). Low-level dither
# encodes at ~144 kbps (~18 KB/s loopback-only while idle, ~3 Ogg pages/s or
# ~350 ms/page), keeping /stream.flac connected while staying inaudible and
# free of blank.skip's #660 CPU spin. Every other mount is CBR and codes it at
# its usual size.
#
# Known limit, unlike #2138's Opus fix: FLAC's <burst-size> is sized for
# ~900 kbps of music (22 s x 900 x 125 = 2,475,000 B), and at ~142 kbps that
# many bytes holds ~139 s of idle dither. A client tuning /stream.flac after
# an idle longer than that hears ~139 s of near-silence before the programme
# its connection woke (the web player never tunes FLAC, so idleSkip cannot
# shed it). Dither loud enough to close the gap would be audible: each 6 dB
# adds only ~88 kbps.
idle_silence = amplify(id="idle_silence", override=null, 0.00005, noise())
radio = switch(
  id="idle_gate",
  track_sensitive=false,
  [({programme_paused()}, idle_silence), ({true}, radio)]
)

# blank.skip was REMOVED here (#660): with no music in the chain it busy-loops
# at ~100% CPU and starves Icecast, measured in ANY position. The emergency
# single already covers a dead source.

# MUSIC STARVE GUARD (#1300 bug 7). `rotate` skips unavailable sources, so with
# the music chain starved the jingle rotate serves stingers back to back forever
# and the `emergency` fallback cannot see it — `radio` is still available,
# because it is producing jingles (measured: music_ready=false,
# jingles_ready=true, radio_ready=true).
#
# So sample the PRE-rotate chain (music_meta) and, after a sustained window,
# make jingles unavailable: the rotate empties, `radio` goes unavailable, and
# the emergency single fires.
#
# The window IS the "a jingle may cover a brief hiccup" behaviour — the chain is
# legitimately not-ready while a request resolves at a boundary (bounded by the
# controller's SKIP_COMMIT_WAIT_MS = 20s). Recovery is unconditional: any tick
# that sees the source ready clears the latch. Suppressed while the idle gate
# holds the programme frozen (idle or off air), and entering it clears the latch
# outright.
STARVE_GRACE_SEC = 30.0
STARVE_SAMPLE_SEC = 1.0

# The heartbeat refreshes `at` while the outage lasts, and deliberately does NOT
# run at the sample rate: the consumer only needs the marker younger than
# STARVE_MARKER_STALE_MS (60s, controller/src/broadcast/music-starve-pure.ts),
# and 1.0s would be ~3,600 atomic rewrites an hour on a state dir that is often
# an SD card or a spinning array. 10s keeps a 6x margin. EDGE writes (latch,
# recovery, startup) stay immediate.
STARVE_HEARTBEAT_SEC = 10.0

starved_for = ref(0.0)
starved_since = ref(0.0)
last_marker_write = ref(0.0)

# NEVER let this raise. An uncaught exception inside a thread.run callback kills
# that thread PERMANENTLY, freezing the guard at whatever it last latched —
# worst case the emergency loop forever with no path back (observed as an EACCES
# on an unwritable state mount). Reporting must not share a failure domain with
# the guard it reports on.
def write_starve_marker(starved, since) =
  # Stamped for EVERY write, edge or heartbeat, so an edge write restarts the
  # heartbeat window. Set before the write so a throwing write still spaces out
  # retries.
  last_marker_write := time()
  try
    file.write(
      data=json.stringify(compact=true, {
        starved = starved,
        since = since,
        at = time()
      }),
      atomic=true,
      temp_dir=starve_tmp_dir,
      "#{state_dir}/music-starved.json"
    )
  catch err do
    log(label="subwave", "music-starved.json write failed (#{err})")
  end
end

# Publish the healthy state at startup so a working station has the file.
write_starve_marker(false, 0.0)

thread.run(every=STARVE_SAMPLE_SEC, fun () -> begin
  if programme_paused() then
    starved_for := 0.0
    if music_starved() then
      music_starved := false
      write_starve_marker(false, 0.0)
    end
  elsif source.is_ready(music_meta) then
    starved_for := 0.0
    if music_starved() then
      music_starved := false
      log(label="subwave", "music source recovered - jingle rotate re-armed")
      write_starve_marker(false, 0.0)
    end
  else
    starved_for := starved_for() + STARVE_SAMPLE_SEC
    if music_starved() then
      # Refreshes `at` so the controller can tell a live outage from a marker
      # left by a mixer that died mid-outage.
      if time() - last_marker_write() >= STARVE_HEARTBEAT_SEC then
        write_starve_marker(true, starved_since())
      end
    elsif starved_for() >= STARVE_GRACE_SEC then
      music_starved := true
      starved_since := time()
      log(
        label="subwave",
        "MUSIC SOURCE STARVED for #{starved_for()}s - jingles gated off, emergency loop takes over"
      )
      write_starve_marker(true, starved_since())
    end
  end
end)

# BROADCAST BUS — masters preserved; the brick-wall limiter (20:1 at -1 dBFS) is
# the ONLY processing. A -14 LUFS normaliser, stereo widener and bus compressor
# were all removed for reshaping the masters. The limiter stays because MP3
# encoding generates inter-sample peaks ~0.5-1 dB over the source, so modern
# masters (~-0.3 dBFS TP) would clip decoders. Typically 0 dB of reduction.

radio = compress(
  attack=1.0,
  release=80.0,
  threshold=-1.0,
  ratio=20.0,
  knee=0.5,
  gain=0.0,
  radio
)

stream_clock = ref({subsonic_id="", filename="", requestId="", clip=false, startedAtMs=0, trackStartedAtMs=0})
written_stream_clock = ref(0)
recent_stream_requests = ref([])

# Record the track mark on the final shared mix, after transitions, beds and
# ducking have been composed, but BEFORE metadata.map strips track metadata and
# insert_metadata turns the root into the continuous ICY output track. The
# public player applies its listener buffer to this anchor; the Admin applies
# that buffer plus its saved manual correction.
#
# Capture time on the streaming thread. A single writer publishes snapshots
# outside that thread, in order. A stem clip and the native request following
# it share a song clock but each keeps its own physical entry time.
radio.on_metadata(synchronous=true, fun (m) -> begin
  marked = m["subwave_clock_id"] != ""
  track_id = if marked then m["subwave_clock_id"] else m["subsonic_id"] end
  filename = if marked then m["subwave_clock_filename"] else m["filename"] end
  rid = if marked then m["subwave_clock_rid"] else m["rid"] end
  is_clip = (if marked then m["subwave_clock_clip"] else m["subwave_clip"] end) == "1"
  request_key = "#{rid}:#{filename}:#{track_id}"
  previous = stream_clock()
  if track_id != "" and filename != ""
      and (marked or (m["subwave_kind"] == "" and m["subwave_jingle"] != "true"
        and m["liq_cross_replayed_metadata"] != "true"))
      and not list.mem(request_key, recent_stream_requests()) then
    seam_wait = if marked then float_of_string(default=0., m["subwave_clock_delay"]) else 0. end
    output_at = int_of_float((time() + seam_wait) * 1000.)
    song_at = if track_id == previous.subsonic_id and (is_clip or previous.clip) then previous.trackStartedAtMs else output_at end
    recent_stream_requests := list.prefix(8, list.cons(request_key, recent_stream_requests()))
    stream_clock := {subsonic_id=track_id, filename=filename, requestId=rid, clip=is_clip, startedAtMs=output_at, trackStartedAtMs=song_at}
  end
end)
# The single writer. The streaming thread only notices an unpublished stamp
# (the frame check below) and starts this, never while a write is under way:
# the flag is cleared last, after the write, so two writes never overlap, and
# a stamp that lands during one is picked up at the next frame.
stream_clock_writing = ref(false)
def publish_stream_clock() =
  stamp = stream_clock()
  try
    file.write(
      data=json.stringify(compact=true, stamp),
      atomic=true,
      temp_dir=stream_clock_tmp_dir,
      "#{state_dir}/stream-clock.json"
    )
  catch err do
    log(label="stream.clock", level=2, "Could not publish final mix timing: #{error.message(err)}")
  end
  written_stream_clock := stamp.startedAtMs
  stream_clock_writing := false
end
# Checked once a frame, on the streaming thread: two refs, and a task only
# when there is something to write. It was a thread.run poll every 0.1 s, and
# every periodic task wakes the whole scheduler (five generic and two
# non-blocking threads): that poll alone cost 0.54 points of a core while idle
# and 0.26 off air, and this check costs a little of it back, so the station
# is 0.24-0.37 lighter idle and 0.18 off air (2.4.6, paired runs). The stamps
# are the same; the file lands within a frame or two of the mark instead of
# within 0.1 s.
radio.on_frame(before=false, synchronous=true, fun () -> begin
  if not stream_clock_writing() and stream_clock().startedAtMs != written_stream_clock() then
    stream_clock_writing := true
    thread.run(fast=false, publish_stream_clock)
  end
end)

# METADATA — ICY title driven explicitly from the pre-cross on_meta hook so it
# matches now-playing.json. BOTH operators are load-bearing:
#  1. metadata.map strip kills ALL metadata still flowing through the chain.
#     dj_transition's fades pass initial_metadata=, so ~crossfade seconds after
#     on_meta fires the cross re-emits the OUTGOING track's metadata, which
#     would clobber the title back and freeze Icecast one track behind.
#  2. insert_metadata is then the ONLY source of stream metadata, pushed from
#     on_meta.
radio = metadata.map(update=false, strip=true, fun(_) -> [], radio)
radio = insert_metadata(radio)

# The delayed skip of a cancelled live mic hold (on_meta): only while that hold
# is still the item on the music chain, so it never cuts the track after it.
# Never raises: it runs in a thread.run callback.
def skip_cancelled_mic_hold(hold) =
  if mic_hold_skip_id() == hold then
    mic_hold_skip_id := ""
    skip_hold = mic_hold_skip()
    try
      skip_hold()
    catch err do
      log(label="subwave", "cancelled mic hold skip failed (#{err})")
    end
  end
end

# The song last announced, kept so stream_on can put it back: stream_off takes
# now-playing.json away while the station is off air, the song resumes where it
# froze, and nothing announces it a second time. The original stamp goes back
# with it, so the controller sees the same play, not a new one.
now_playing_payload = ref("")
now_playing_icy = ref([])

# Never raises: a failed write must not cost the ICY title or stream_on.
def write_now_playing() =
  # atomic=true — the controller re-reads this every 1.5s and treats ANY parse
  # failure as null, so an in-place write blanks now-playing for a tick.
  # temp_dir keeps the rename on the state fs (#1240, see ensure_tmp_dir).
  try
    file.write(data=now_playing_payload(), atomic=true, temp_dir=np_tmp_dir, "#{state_dir}/now-playing.json")
  catch err do
    log(label="subwave", "now-playing.json write failed (#{err})")
  end
end

# Off air the file stays gone: a song announced as the station went off waits
# for stream_on. A function, so on_meta keeps one branch per kind of item.
def publish_now_playing() =
  if stream_on() then write_now_playing() end
end

def on_meta(m) =
  fade_out_on_new_item()
  title = m["title"]
  artist = m["artist"]
  album = m["album"]
  filename = m["filename"]
  subsonic_id = m["subsonic_id"]
  # A live mic's hold is on air until the next item's metadata arrives.
  mic_hold_on_air := false
  mic_hold_skip_id := ""
  # BEDS — an instrumental the controller pushed into dj_queue for the DJ to
  # talk over BETWEEN songs (broadcast/beds.ts). It rides the music chain but is
  # NOT a song: never reaches now-playing.json, never pushes an ICY title. It
  # carries no title/artist, so it must branch BEFORE the gate below, which
  # would drop it silently — this marker is the only way the controller learns
  # "bed on air, air the link now".
  if m["subwave_kind"] == "mic-hold" and list.mem(m["subwave_mic_id"], mic_hold_cancelled()) then
    # A hold cancelled while the mixer already held it: not a break. Skipped
    # once the crossfade into it has run, so the skip lands on the hold itself.
    hold = m["subwave_mic_id"]
    jingle_now_on_air := false
    bed_on_air := false
    pause_talk_on_air := false
    mic_hold_cancelled := list.filter(fun (h) -> h != hold, mic_hold_cancelled())
    mic_hold_skip_id := hold
    log("on_meta: live mic hold #{hold} was cancelled, skipping it")
    thread.run(delay=crossfade_duration() + 1., fun () -> skip_cancelled_mic_hold(hold))
  elsif m["subwave_kind"] == "mic-hold" then
    # LIVE MIC: the music holds while the DJ talks. Not a song: no
    # now-playing.json, no ICY title. The marker is how the controller learns
    # the break has started and opens the mic.
    jingle_now_on_air := false
    bed_on_air := false
    pause_talk_on_air := false
    mic_hold_on_air := true
    mic_hold_id := m["subwave_mic_id"]
    log("on_meta: live mic hold started (#{mic_hold_id()})")
    file.write(
      data=json.stringify(compact=true, {
        holdId = m["subwave_mic_id"],
        startedAt = time()
      }),
      atomic=true,
      temp_dir=mic_hold_tmp_dir,
      "#{state_dir}/mic-hold-playing.json"
    )
  elsif m["subwave_kind"] == "pause-talk" then
    jingle_now_on_air := false
    bed_on_air := false
    pause_talk_on_air := true
    log("on_meta: pause-talk silence started (#{filename})")
    file.write(
      data=json.stringify(compact=true, {
        filename = filename,
        pauseId = m["subwave_pause_id"],
        startedAt = time()
      }),
      atomic=true,
      temp_dir=pause_talk_tmp_dir,
      "#{state_dir}/pause-talk-playing.json"
    )
  elsif m["subwave_kind"] == "bed" then
    jingle_now_on_air := false
    pause_talk_on_air := false
    log("on_meta: bed started (#{filename})")
    bed_on_air := true
    # The lengths the controller cut this bed to (beds.ts bedUri), copied so
    # the admin seam read can say how long it is on air (#2517). An absent
    # field (a bed pushed by an older controller) is written as 0. for the
    # length and -1. for the two fades, whose 0. is real: the reader drops
    # both as unknown.
    file.write(
      data=json.stringify(compact=true, {
        filename = filename,
        startedAt = time(),
        durationSec = float_of_string(default=0., m["subwave_bed_sec"]),
        crossSec = float_of_string(default=-1., m["subwave_bed_cross_sec"]),
        entrySec = float_of_string(default=-1., m["subwave_bed_entry_sec"])
      }),
      atomic=true,
      temp_dir=bed_tmp_dir,
      "#{state_dir}/bed-playing.json"
    )
  elsif title != "" or artist != "" then
    bed_on_air := false
    pause_talk_on_air := false
    jingle_now_on_air := false
    log("on_meta: title=#{title} | artist=#{artist} | album=#{album} | id=#{subsonic_id}")
    ts = int_of_float(time())
    overlay_music_timestamp := ts
    # json.stringify, not interpolation: titles with embedded quotes or
    # backslashes produce invalid JSON.
    now_playing_payload := json.stringify(compact=true, {
      title = title,
      artist = artist,
      album = album,
      subsonic_id = subsonic_id,
      filename = filename,
      flowId = m["subwave_flow"],
      flowIndex = int_of_string(default=0, m["subwave_flow_index"]),
      requestId = m["rid"],
      timestamp = ts,
      cueOutSec = float_of_string(default=0., m["liq_cue_out"]),
      # The verified grid cross for this track's exit (0. = none), so the
      # controller's seam forecast drops a proposal the proof refused.
      gridCrossSec = verified_grid_cross(m)
    })
    publish_now_playing()
    # Same metadata onto the Icecast stream, so the ICY title tracks the current
    # song instead of lagging a transition behind.
    now_playing_icy := [
      ("title", title),
      ("artist", artist),
      ("album", album)
    ]
    radio.insert_metadata(now_playing_icy())
  else
    # Untitled, non-bed metadata (emergency single, untagged local file).
    # Nothing to publish, but it still marks the bed's end: without this reset
    # bed_on_air latches true and starves the jingle rotate until the next
    # tagged song.
    bed_on_air := false
    pause_talk_on_air := false
    jingle_now_on_air := false
  end
end

# Attached to `music_meta`, the PRE-cross handle (post-cross fires twice).
# on_metadata rather than on_track, because on_track gets swallowed by source
# switches (request queue -> auto playlist). synchronous=false: on_meta does
# file I/O, so it runs on the task queue, not the streaming thread.
music_meta.on_metadata(synchronous=false, fun(m) -> begin
  if m["subwave_flow"] == "" or int_of_string(default=0, m["subwave_flow_index"]) == 0 then on_meta(m) end
end)
flow_output.on_metadata(synchronous=false, fun(m) -> begin
  token = "#{m[\"subwave_flow\"]}:#{m[\"subwave_flow_index\"]}"
  if m["subwave_flow"] != "" and int_of_string(default=0, m["subwave_flow_index"]) > 0 and flow_last_event() != token then
    flow_last_event := token
    on_meta(m)
  end
end)

# OUTPUT — broadcast to Icecast.
#
# Stream on/off control. Icecast outputs can't pause, but they can be shut down
# and recreated: stream_off disconnects every mount and stops the hourly
# archive, stream_on recreates them. force_start is what lets a recreated output
# start after init. State lives in refs, read back over telnet; NOT persisted.
# In between, the idle gate freezes the programme and `keepalive` pulls it, so
# the clock never stops under `cross` (IDLE GATE, above). It encodes nothing,
# and it exists only off air: every output walks the whole chain per frame, and
# one kept on air as well cost 0.8 points of a core (8.3% to 9.1%, 2.4.6).
#
# /stream.mp3 is the universal floor and always serves. Its default bitrate is
# 192, not 128: dense brick-walled masters produce audible encode grain at 128.
# Other mounts are opt-in and an unused mount costs nothing.
settings.init.force_start := true

# TEMPORARY (re-harden later): the broadcast entrypoint launches liquidsoap as
# root because the 2.4.4 base image changed the `liquidsoap` user's uid and made
# the persisted state files unwritable. Without this, liquidsoap refuses to
# start under a root euid. Revert with docker/broadcast-entrypoint.sh once the
# state files are re-chowned.
settings.init.allow_root := true

# Hourly archive path. The `{...}` wrapper makes it a GETTER so strftime re-runs
# each time output.file reopens; a bare string skips strftime and writes
# everything to one literal "%Y-%m-%d/%H-00.mp3" truncated each hour.
archive_path = {time.string("#{state_dir}/archive/%Y-%m-%d/%H-00.mp3")}

def make_stream_outputs() =
  # Every encoder below picks its bitrate from a fixed set of branches because
  # %mp3/%opus/%fdkaac(bitrate=…) each need a parse-time literal int — a ref
  # won't do. Keep the branches in sync with SETTINGS_MP3_BITRATES /
  # SETTINGS_OPUS_BITRATES / SETTINGS_AAC_BITRATES in
  # controller/src/schemas/settings.ts.
  br = stream_bitrate()
  mp3_enc =
    if br <= 64 then
      %mp3(bitrate=64, samplerate=44100, stereo=true)
    elsif br <= 96 then
      %mp3(bitrate=96, samplerate=44100, stereo=true)
    elsif br <= 128 then
      %mp3(bitrate=128, samplerate=44100, stereo=true)
    elsif br <= 160 then
      %mp3(bitrate=160, samplerate=44100, stereo=true)
    elsif br <= 192 then
      %mp3(bitrate=192, samplerate=44100, stereo=true)
    else
      %mp3(bitrate=320, samplerate=44100, stereo=true)
    end
  mp3_out = output.icecast(
    mp3_enc,
    id="stream_mp3",
    fallible=true,
    host=environment.get(default="icecast", "ICECAST_HOST"),
    port=7702,
    password=environment.get("ICECAST_SOURCE_PASSWORD"),
    mount="/stream.mp3",
    name=station_name(),
    description="Personal frequency from the homelab",
    genre="Various",
    url="http://localhost:7700",
    radio
  )
  # Opus mandates 48 kHz internally, so this mount also costs a 44.1->48k
  # resample. application="audio" is the music tuning; 96 kbps is the
  # music-transparent default. When off, neither is built.
  #
  # Hard CBR (vbr="none", #2138): Icecast's <burst-size> is a byte count sized
  # from this bitrate, so it holds bufferSeconds only if every second costs the
  # same. Constrained VBR coded digital silence at ~1.6 kbps, so after an idle
  # pause the burst reached back past the pause into stale music, and a new
  # listener waited out the whole pause. CBR pads silence to the bitrate; Ogg
  # framing adds ~1%, so the burst is a little under bufferSeconds.
  opus_shutdown =
    if opus_enabled() then
      obr = opus_bitrate()
      opus_enc =
        if obr <= 96 then
          %opus(bitrate=96, samplerate=48000, channels=2, application="audio", vbr="none")
        elsif obr <= 128 then
          %opus(bitrate=128, samplerate=48000, channels=2, application="audio", vbr="none")
        elsif obr <= 192 then
          %opus(bitrate=192, samplerate=48000, channels=2, application="audio", vbr="none")
        elsif obr <= 256 then
          %opus(bitrate=256, samplerate=48000, channels=2, application="audio", vbr="none")
        else
          %opus(bitrate=320, samplerate=48000, channels=2, application="audio", vbr="none")
        end
      opus_out = output.icecast(
        opus_enc,
        id="stream_opus",
        fallible=true,
        # Ogg-Opus metadata must stay in the encoder: Icecast does not apply
        # external ICY updates to this codec, while false emits native chained tags.
        send_icy_metadata=false,
        host=environment.get(default="icecast", "ICECAST_HOST"),
        port=7702,
        password=environment.get("ICECAST_SOURCE_PASSWORD"),
        mount="/stream.opus",
        name=station_name(),
        description="Personal frequency from the homelab",
        genre="Various",
        url="http://localhost:7700",
        radio
      )
      opus_out.shutdown
    else
      fun () -> ()
    end
  # Ogg-wrapped FLAC — streamable over Icecast, unlike the file-oriented native
  # %flac. No resample, no bitrate to pick: compression=5 is the FLAC default
  # and 16-bit is universally decodable.
  flac_shutdown =
    if flac_enabled() then
      flac_source = if flac_titles() then (radio : source) else source.drop.metadata(radio) end
      flac_out = output.icecast(
        %ogg(
          %flac(
            samplerate=44100,
            channels=2,
            compression=5,
            bits_per_sample=16
          )
        ),
        id="stream_flac",
        fallible=true,
        # Ogg-FLAC metadata must stay in the encoder: Icecast does not apply
        # external ICY updates to this codec, while false emits native chained tags.
        # Each tag starts a new Ogg section with its clock back at zero, where
        # some players stop or reconnect (VLC 3): flac_titles off sends one
        # section for the whole connection, and no titles.
        send_icy_metadata=false,
        host=environment.get(default="icecast", "ICECAST_HOST"),
        port=7702,
        password=environment.get("ICECAST_SOURCE_PASSWORD"),
        mount="/stream.flac",
        name=station_name(),
        description="Personal frequency from the homelab — lossless",
        genre="Various",
        url="http://localhost:7700",
        flac_source
      )
      flac_out.shutdown
    else
      fun () -> ()
    end
  # AAC-LC over Icecast as raw ADTS, for players that lack Opus.
  # afterburner=true trades CPU for quality; no resample; format="audio/aac"
  # pins the mount's advertised MIME so clients recognise the ADTS stream.
  aac_shutdown =
    if aac_enabled() then
      abr = aac_bitrate()
      aac_enc =
        if abr <= 128 then
          %fdkaac(bitrate=128, aot="mpeg4_aac_lc", transmux="adts", afterburner=true, samplerate=44100, channels=2)
        elsif abr <= 192 then
          %fdkaac(bitrate=192, aot="mpeg4_aac_lc", transmux="adts", afterburner=true, samplerate=44100, channels=2)
        else
          %fdkaac(bitrate=256, aot="mpeg4_aac_lc", transmux="adts", afterburner=true, samplerate=44100, channels=2)
        end
      aac_out = output.icecast(
        aac_enc,
        id="stream_aac",
        format="audio/aac",
        fallible=true,
        host=environment.get(default="icecast", "ICECAST_HOST"),
        port=7702,
        password=environment.get("ICECAST_SOURCE_PASSWORD"),
        mount="/stream.aac",
        name=station_name(),
        description="Personal frequency from the homelab",
        genre="Various",
        url="http://localhost:7700",
        radio
      )
      aac_out.shutdown
    else
      fun () -> ()
    end
  # Hourly archive. A second MP3 encoder running 24/7 is the biggest CPU cost in
  # the broadcast container, so the whole output is guarded. Built in here so it
  # follows the on-air lifecycle — off air stops the recording, rather than
  # writing hourly files of the emergency loop.
  archive_shutdown =
    if archive_enabled() then
      br = archive_bitrate()
      arch_out =
        if br <= 64 then
          output.file(%mp3(bitrate=64), fallible=true, reopen_when={0m0s}, archive_path, radio)
        elsif br <= 96 then
          output.file(%mp3(bitrate=96), fallible=true, reopen_when={0m0s}, archive_path, radio)
        elsif br <= 128 then
          output.file(%mp3(bitrate=128), fallible=true, reopen_when={0m0s}, archive_path, radio)
        elsif br <= 160 then
          output.file(%mp3(bitrate=160), fallible=true, reopen_when={0m0s}, archive_path, radio)
        elsif br <= 192 then
          output.file(%mp3(bitrate=192), fallible=true, reopen_when={0m0s}, archive_path, radio)
        else
          output.file(%mp3(bitrate=320), fallible=true, reopen_when={0m0s}, archive_path, radio)
        end
      arch_out.shutdown
    else
      log("Hourly archive disabled — set archive.enabled=true in settings to re-enable")
      fun () -> ()
    end
  fun () -> begin
    mp3_out.shutdown()
    opus_shutdown()
    flac_shutdown()
    aac_shutdown()
    archive_shutdown()
  end
end

stream_shutdown = ref(fun () -> ())
keepalive_shutdown = ref(fun () -> ())

# The song the station went off air on is announced again before the gate opens,
# so its write never meets the next song's (on_meta) in np_tmp_dir. The
# keepalive and the real outputs overlap at both ends: one of them always pulls.
def stream_up() =
  if not stream_on() then
    stream_shutdown := make_stream_outputs()
    if now_playing_payload() != "" then
      write_now_playing()
      radio.insert_metadata(now_playing_icy())
    end
    stream_on := true
    keepalive_off = keepalive_shutdown()
    keepalive_shutdown := fun () -> ()
    keepalive_off()
  end
end

def stream_down() =
  if stream_on() then
    keepalive = output.dummy(id="keepalive", fallible=true, radio)
    keepalive_shutdown := keepalive.shutdown
    fn = stream_shutdown()
    fn()
    stream_on := false
    # Drop now-playing.json so the UI stops advertising the last track: the
    # controller reads a missing file as "nothing playing". stream_up puts it
    # back.
    if file.exists("#{state_dir}/now-playing.json") then
      file.remove("#{state_dir}/now-playing.json")
    end
  end
end

# On air at startup, hourly archive included.
stream_up()

# CONTROL — telnet commands, all operator-only, driven by the controller.
#
# `restart` is how every liquidsoap_*.txt setting takes effect: shut down, and
# the container restart-policy brings us back ~3s later with the new values.
server.register(
  "restart",
  description="Shut down so the container restarts with new settings",
  usage="restart",
  fun(_) -> begin
    log("Restart requested via server command")
    shutdown()
    "OK"
  end
)

# An older/unrestarted mixer cannot prove safety: the controller requires both
# this proof and a running ratio of zero before offering an overlay.
server.register(
  "jingle_overlay_status",
  description="Safety and running rotate ratio for optional over-music IDs",
  usage="jingle_overlay_status",
  fun(_) -> json.stringify(compact=true, {
    safe = jingle_overlay_safe(),
    mixerRatio = jingle_ratio(),
    remainingSeconds = source.remaining(music_meta),
    crossfadeSeconds = crossfade_duration()
  })
)

# The controller plans a Hot Mix seam only for a mixer that built the stretch
# (liquidsoap_hotmix.txt is read once, at startup): without it the seam would
# be cut on a bar line and overlap at two tempos.
server.register(
  "hotmix_status",
  description="Whether this mixer built the DJ Hot Mix tempo stretch",
  usage="hotmix_status",
  fun(_) -> if hot_mix_stretch() then "true" else "false" end
)

# The safe transition (HOT MIX SAFE OUT in dj_transition, built with the
# stretch): the controller stamps liq_safe_out/liq_safe_lead only for a mixer
# that answers true here; an older one answers "unknown command" and the seam
# stays the plain crossfade it was.
server.register(
  "hotmix_safe",
  description="Whether this mixer runs the DJ Hot Mix safe transition",
  usage="hotmix_safe",
  fun(_) -> if hot_mix_stretch() then "true" else "false" end
)

# The bass move (HOT MIX BASS MOVE in dj_transition): a seam placed on the
# kicks for it airs as the trim alone without it, so the controller asks this
# before placing one; an older mixer answers "unknown command".
server.register(
  "hotmix_bass",
  description="Whether this mixer runs the DJ Hot Mix bass move",
  usage="hotmix_bass",
  fun(_) -> if hot_mix_stretch() then "true" else "false" end
)

# The per-track bass pots (DESK BASS POT): the controller stamps every
# beat-mixed seam with liq_mix_bass="build" only for a mixer that answers true;
# an older one answers "unknown command" and the outgoing bass is held.
server.register(
  "hotmix_pots",
  description="Whether this mixer runs the DJ Hot Mix bass pots",
  usage="hotmix_pots",
  fun(_) -> if hot_mix_stretch() then "true" else "false" end
)

# Off air / back on air on demand — the mounts go away entirely, and the
# programme freezes until they come back. Contrast the idle gate below, which
# keeps them up.
server.register(
  "stream_off",
  description="Take the station off air (disconnect the Icecast mount)",
  usage="stream_off",
  fun(_) -> begin
    log("Stream taken off air via server command")
    cancel_jingle_overlay()
    # As idle_on: a fade cannot finish while the chain is frozen.
    cancel_fade_out()
    stream_down()
    "OK"
  end
)

server.register(
  "stream_on",
  description="Bring the station back on air",
  usage="stream_on",
  fun(_) -> begin
    log("Stream brought back on air via server command")
    cancel_jingle_overlay()
    stream_up()
    "OK"
  end
)

server.register(
  "stream_status",
  description="Report whether the station is on air (on/off)",
  usage="stream_status",
  fun(_) -> if stream_on() then "on" else "off" end
)

# Pause / resume while keeping the mounts up (the idle gate above). Idempotent
# and logs only on a state change, so the controller can re-assert cheaply.
server.register(
  "idle_on",
  description="Silence the programme while nobody listens (mounts stay up)",
  usage="idle_on",
  fun(_) -> begin
    if not idle_mode() then
      log("Idle gate ON via server command — programme paused, mounts stay up")
    end
    cancel_jingle_overlay()
    # A fade cannot finish while the chain is frozen; the track resumes whole.
    cancel_fade_out()
    idle_mode := true
    "OK"
  end
)

server.register(
  "idle_off",
  description="Resume the programme after an idle pause",
  usage="idle_off",
  fun(_) -> begin
    if idle_mode() then
      log("Idle gate OFF via server command — programme resumed")
    end
    cancel_jingle_overlay()
    idle_mode := false
    "OK"
  end
)

server.register(
  "idle_status",
  description="Report whether the idle gate is active (on/off)",
  usage="idle_status",
  fun(_) -> if idle_mode() then "on" else "off" end
)

# Skip the current track: .skip() on music_bus propagates down the music chain
# and force-ends the track, after which cross runs the normal dj_transition into
# the next one (dj_queue item, else auto). Never on `radio`, the final source:
# that carries the voice, link and effects layers too, and a skip there also
# ended whatever clip was on air (#2750, scripts/liquidsoap-skip-speech.py).
# PAUSED while the programme is frozen (programme_paused): the skip would end the
# gate's silence and nothing else.
#
# Fade out now: the skip that ends a fade, the fade's own or an operator skip
# while one runs. A hard switch, never a crossfade: it raises
# `fade_out_skip_pending`, so the seam it causes (fade_out_transition) takes the
# incoming track alone and resets the gain there (FADE OUT NOW, above). It
# bumps the generation, so a fade's delayed skip still waiting stands down, and
# the safety net puts the gain back if no seam follows (nothing ready), so the
# dead-air guard is never muted.
def fade_out_skip() =
  fade_out_gen := fade_out_gen() + 1
  gen = fade_out_gen()
  fade_out_skip_pending := true
  try
    music_bus.skip()
  catch err do
    log(label="subwave", "fade_out skip failed (#{err})")
  end
  thread.run(delay=3., fun () -> begin
    if fade_out_skip_pending() and fade_out_gen() == gen then
      log(label="subwave", "fade_out: no seam followed the skip, gain restored")
      cancel_fade_out()
    end
  end)
end

# Every skip from outside a fade: the `skip` command and both mic-hold skips.
# Mid-fade it is the fade's hard switch, never a crossfade that brings the faded
# track back up.
def skip_music() =
  if fade_out_start() >= 0. then
    log("Skip during a fade: hard switch")
    fade_out_skip()
  else
    music_bus.skip()
  end
end

# The cancelled mic hold's skip (on_meta above).
mic_hold_skip := skip_music

server.register(
  "skip",
  description="Skip the currently playing track",
  usage="skip",
  fun(_) -> if programme_paused() then
    log("Skip refused: the programme is paused")
    "PAUSED"
  else
    log("Skip requested via server command")
    skip_music()
    "OK"
  end
)

# Fade out now (S7): ramp the music bus to silence over <seconds>, then skip,
# as the FADE OUT NOW block above describes. BUSY while one runs; PAUSED while
# the programme is frozen, as `skip`; ERROR on a length outside (0, 60].
server.register(
  "fade_out",
  description="Fade the current track out over <seconds>, then skip it",
  usage="fade_out <seconds>",
  fun(arg) -> begin
    d = float_of_string(default=0., string.trim(arg))
    if d <= 0. or d > 60. then
      "ERROR: seconds must be in (0, 60]"
    elsif programme_paused() then
      "PAUSED"
    elsif fade_out_start() >= 0. then
      "BUSY"
    else
      gen = fade_out_gen()
      fade_out_dur := d
      fade_out_start := time()
      log("Fade out requested via server command (#{d}s)")
      thread.run(delay=d, fun () -> begin
        if fade_out_gen() == gen then
          # The gain stays at 0: the seam this skip causes resets it.
          fade_out_skip()
        end
      end)
      "OK"
    end
  end
)

# Stop speech (#2759): fade out the clip on air, then drop it and whatever is
# queued behind it. The controller hands over one segment at a time across both
# speech layers, so what is behind it is the rest of the same segment, the other
# speakers' lines. An over-music jingle ID rides intro_queue but is not speech,
# so it is left alone.
#
# The song plays on, except under a pause-and-talk break or a bed: those are on
# air only to carry the words, so the next song starts.
#
# OK once the fade has started, BUSY while one already runs, IDLE when nothing is
# being said, PAUSED while the programme is frozen, as `skip`.
def voice_waiting() =
  source.remaining(voice_queue) > 0. or list.length(voice_queue.queue()) > 0
end

def intro_waiting() =
  m = intro_overlay_metadata()
  overlay = m["subwave_jingle_overlay"] == "true"
  waiting = source.remaining(intro_queue) > 0. or list.length(intro_queue.queue()) > 0
  waiting and not overlay
end

def drop_speech(name, drop) =
  try
    drop()
  catch err do
    log(label="subwave", "speech_stop: #{name} not dropped (#{err})")
  end
end

def finish_speech_stop(in_voice, in_intro) =
  if in_voice then
    drop_speech("voice", fun () -> begin voice_queue.set_queue([]) voice_queue.skip() end)
  end
  if in_intro then
    drop_speech("intro", fun () -> begin intro_queue.set_queue([]) intro_queue.skip() end)
  end
  # Nothing is being said any more, so the jingle gate opens: the one place it is
  # shortened, because both layers are silent now.
  voice_until := time() + 2.
  if pause_talk_on_air() or bed_on_air() then skip_music() end
  # Longer than a frame, shorter than the 0.5 s poll and the lead-in before the
  # next clip's first word.
  thread.run(delay=0.3, fun () -> speech_stop_at := -1.)
end

server.register(
  "speech_stop",
  description="Fade out the speech on air and drop the rest of its segment",
  usage="speech_stop",
  fun(_) -> begin
    in_voice = voice_waiting()
    in_intro = intro_waiting()
    if programme_paused() then
      "PAUSED"
    elsif speech_stop_at() >= 0. then
      "BUSY"
    elsif not in_voice and not in_intro then
      "IDLE"
    else
      log("Speech stopped via server command")
      speech_stop_at := time()
      thread.run(delay=SPEECH_STOP_FADE_SEC, fun () -> finish_speech_stop(in_voice, in_intro))
      "OK"
    end
  end
)

server.register(
  "subhttp_probe_status",
  description="Consume a proto_subhttp completion outcome: ready / failed / pending",
  usage="subhttp_probe_status <probe-id>",
  fun(arg) -> take_subhttp_outcome(string.trim(arg))
)

# Whether this container can read a regular file. The controller asks with a
# real file off its MUSIC_LIBRARY_PATH mount (music/library-mount.ts) and only
# sends a local path once this says "yes", because the mixer is what opens the
# file and the default compose files mount no library here. Read-only: `test`
# stats the path and opens nothing, so a large file costs nothing. The timeout
# bounds a hung mount, and an unanswered question reads "no", the safe side: the
# track streams.
server.register(
  "path_readable",
  description="Whether the mixer can read a regular file at this path: yes / no",
  usage="path_readable <path>",
  fun(arg) -> begin
    path = process.quote(string.trim(arg))
    try
      if process.test(timeout=1., "test -f #{path} && test -r #{path}") then "yes" else "no" end
    catch _ do
      "no"
    end
  end
)

# Whether `jingles.reload` replaces the rotate's playlist between stingers
# (#2367). Registered whatever the rotate, so "unknown command" here always
# means a mixer older than the swap, never a mixer without a rotate: doctor
# asks, and warns that a show's jingle list starts one stinger late.
server.register(
  "jingle_list_swap",
  description="Whether jingles.reload replaces the playlist between stingers: yes",
  usage="jingle_list_swap",
  fun(_) -> "yes"
)

# What a skip would air next from dj_queue: "ready" (a resolved request is
# waiting), "resolving" (pushed but still downloading, so a skip now falls
# through to auto.m3u), or "empty". The controller polls this before `skip` so
# an operator skip airs the committed pick (#1300 bug 6). A request already
# popped for boundary prefetch is in neither state and reads as "empty", which
# the caller treats as keep-waiting, never as proof of an idle queue.
server.register(
  "dj_queue_status",
  description="Report the pending dj_queue state: ready / resolving / empty",
  usage="dj_queue_status",
  fun(_) -> begin
    q = dj_queue.queue()
    if list.length(q) == 0 then
      "empty"
    else
      ready = list.filter(fun(r) -> request.status(r) == "ready", q)
      if list.length(ready) > 0 then "ready" else "resolving" end
    end
  end
)

# Remove a PENDING request from dj_queue by RID, for DELETE /dj/queue/:trackId.
# Anything on air or already pulled as the next source is no longer in .queue()
# and answers NOT_FOUND, which the caller treats as "too late to cancel".
server.register(
  "dj_queue_remove",
  description="Remove a pending request from dj_queue by request id",
  usage="dj_queue_remove <rid>",
  fun(arg) -> begin
    rid = string.trim(arg)
    q = dj_queue.queue()
    matches = list.filter(fun(r) -> "#{request.id(r)}" == rid, q)
    if list.length(matches) == 0 then
      "NOT_FOUND"
    else
      # Removal MUST go through the stdlib's remove(). A filter +
      # set_queue(kept) rebuild looks equivalent but set_queue() FLUSHES
      # request.dynamic's inner queue wholesale, and a request already popped
      # for prefetch is in NEITHER visible list while its download runs, so the
      # flush orphans it.
      list.iter(fun(r) -> dj_queue.remove(r), matches)
      # Release the dropped request's file/URI now, rather than waiting for
      # Liquidsoap to flag it as leaked.
      list.iter(fun(r) -> request.destroy(r), matches)
      log("Removed request #{rid} from dj_queue via server command")
      "OK"
    end
  end
)

# LIVE MIC (S20). `mic_hold_end <id>` ends the hold on air, so the next track
# starts: only the hold named, so a close that races the hold's own end can
# never skip a song. `mic_hold_cancel <id>` takes a hold not yet on air out of
# dj_queue, matched on the id in its URI (a pending request may not be resolved
# yet, so its metadata is not there to read). One not in that list, still in
# next.txt or already the next source, is remembered and on_meta skips it as it
# airs (`DEFERRED`). A hold on air answers `ON_AIR` and is the
# controller's to end. `mic_status` is what the controller polls while a mic is
# armed or open.
server.register(
  "mic_hold_end",
  description="End the live mic hold on air, if it is this one",
  usage="mic_hold_end <hold-id>",
  fun(arg) -> begin
    hold = string.trim(arg)
    if mic_hold_on_air() and mic_hold_id() == hold then
      log("Live mic hold #{hold} ended via server command")
      skip_music()
      "OK"
    else
      "NOT_ON_AIR"
    end
  end
)

server.register(
  "mic_hold_cancel",
  description="Take a live mic hold not yet on air out of dj_queue",
  usage="mic_hold_cancel <hold-id>",
  fun(arg) -> begin
    hold = string.trim(arg)
    q = dj_queue.queue()
    matches = list.filter(fun(r) -> hold != "" and string.contains(substring="subwave_mic_id=\"#{hold}\"", request.uri(r)), q)
    if hold == "" then
      "NOT_FOUND"
    elsif mic_hold_on_air() and mic_hold_id() == hold then
      "ON_AIR"
    elsif list.length(matches) == 0 then
      kept = list.filter(fun (h) -> h != hold, mic_hold_cancelled())
      mic_hold_cancelled := list.prefix(8, [hold, ...kept])
      log("Live mic hold #{hold} not in dj_queue: it is skipped if it reaches air")
      "DEFERRED"
    else
      list.iter(fun(r) -> dj_queue.remove(r), matches)
      list.iter(fun(r) -> request.destroy(r), matches)
      log("Live mic hold #{hold} taken out of dj_queue via server command")
      "OK"
    end
  end
)

server.register(
  "mic_status",
  description="Live mic: whether it is built and which hold is on air",
  usage="mic_status",
  fun(_) -> json.stringify(compact=true, {
    enabled = mic_enabled(),
    holdOnAir = mic_hold_on_air(),
    holdId = mic_hold_id(),
    # This mixer takes a talk-over (`mic_over_open`). An older one says
    # nothing here, which the controller reads as no.
    over = true,
    overOnAir = mic_over_on_air()
  })
)

# TALK-OVER (S20 stage two, #2684). `mic_over_open <p> <seconds>` sets the mic
# layer's duck to p (the fraction of the music left up) and keeps the jingles
# off for at most `seconds`, the mic's limit; the controller sends it before it
# connects the harbor. `mic_over_close` ends it early. Out-of-range is refused,
# not clamped: the controller bounds both.
server.register(
  "mic_over_open",
  description="Live mic over the music: its duck depth and its limit",
  usage="mic_over_open <p> <seconds>",
  fun(arg) -> begin
    parts = string.split(separator=" ", string.trim(arg))
    p = float_of_string(default=-1., list.nth(default="", parts, 0))
    secs = float_of_string(default=-1., list.nth(default="", parts, 1))
    if not mic_enabled() then
      "OFF"
    elsif p < 0.0 or p > 1.0 or secs <= 0. or secs > 900. then
      "BAD_ARGS"
    else
      mic_over_duck := p
      mic_over_until := time() + secs
      log("Live mic over the music: duck #{p}, up to #{secs}s")
      "OK"
    end
  end
)

server.register(
  "mic_over_close",
  description="End the live mic over the music",
  usage="mic_over_close",
  fun(_) -> begin
    if mic_over_on_air() then log("Live mic over the music closed") end
    mic_over_until := 0.
    "OK"
  end
)
