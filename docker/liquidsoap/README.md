# Liquidsoap 2.4.6

Both the broadcast and AIO images run Liquidsoap 2.4.6 rebuilt from its own
release commit (`f46fec43`, the `v2.4.6` tag) with one patch, `cross.patch`
(The cross patch, below). The `liquidsoap-build` stage compiles it with
`compile.sh` on savonet's CI image, pinned by digest, and the stock
`savonet/liquidsoap:v2.4.6` release, pinned by its multi-platform manifest
digest, is the base whose executable it replaces. Keep both stages identical in
both Dockerfiles; CI compares the two executables.

Two things travel with the base-image swap, both under the encoders:

- **Icecast-KH comes back through deb-multimedia.** The 2.4.5 base image
  shipped with the deb-multimedia repository configured, so the runtime's
  `apt-get install icecast2` resolved to Icecast-KH. Stock 2.4.6 does not, and
  the same line installs Debian's plain Icecast 2.4.4, which parses the
  `<x-forwarded-for>` trusted-proxy list but ignores it: behind the edge proxy
  every listener is recorded with the proxy's container address and countries
  disappear. Both Dockerfiles now add the DMO source explicitly (keyring
  hash-checked) and pin it to `icecast2` alone, and the build fails if the
  installed Icecast is not KH. The keyring pin needs a manual bump when DMO
  rotates its keyring: their pool keeps only the current
  `deb-multimedia-keyring` package, so a source build fails at the `ADD` until
  the URL and both hashes are updated.
- **Liquidsoap's codec stack changes shape.** The old image decoded and encoded
  through DMO's dynamically linked FFmpeg 7.1.4, with DMO's libfdk-aac 2.0.3 and
  DMO's lame. The stock 2.4.6 executable bundles a static FFmpeg 8 and fdk-aac,
  but still links Debian's libmp3lame0, libopus0, libflac and libvorbis
  dynamically, so the image's apt state is still part of the MP3, Opus and FLAC
  encoders. DMO also ships libmp3lame0 (`1:3.100-dmo3`), and the DMO pin above
  keeps it on Debian's build (`3.100-6`), as it does the AIO's CLI `ffmpeg`.
  MP3 encoding therefore moves from DMO's lame to Debian's, both the same
  upstream 3.100.

2.4.6 is the minimum, for two upstream fixes:

- **Unifier growth** ([savonet/liquidsoap#5257](https://github.com/savonet/liquidsoap/pull/5257),
  with #5336 and #5342). On 2.4.5 a long-running station spends an increasing
  share of CPU walking unifier reference chains, and a restart clears the chains
  without fixing their growth. Earlier SUB/WAVE images rebuilt 2.4.5 from source
  with #5257 backported; 2.4.6 ships it. The source build now exists only for
  `cross.patch`.
- **Lost partial frame after `cross`** (#5296). On 2.4.5, `sequence` drops the
  first chunk of the incoming source when the source before it ends partway
  through a 20 ms frame. Every `dj_transition` ends in a `sequence`, so the
  track after a crossfade lost up to one frame, which put up to 20 ms of beat
  error on a stem-blend clip seam (#1933). `scripts/stem-seam-test.sh` sweeps
  the predecessor across a frame and measures 0.3 ms at every phase on 2.4.6.

**Per-operator cost** ([savonet/liquidsoap#5733](https://github.com/savonet/liquidsoap/issues/5733)).
Each source walks its whole subgraph for `remaining` once per frame, uncached,
and a source-level `amplify`/`comb`/`add` (the stdlib `fade.scale` and
`smooth_add` included) is a muxer over the effect and its input, so each
nested one doubles the walk below it. `radio.liq` therefore builds its
transition gestures and its three ducks on tracks (`track.audio.*`, one muxer
per chain for the metadata). On the live 2.4.6 mixer (mp3 only, 2 CPUs) that
took a plain seam from 7.7% to 6.3% of a core and an all-dissolve mixer from
23.9% to 8.1%, every render bit-identical. `smooth_add_track` copies the
2.4.6 stdlib `smooth_add`: recheck it against the stdlib on every upgrade
(the 2.5 stdlib's form passes 2.4.6's `--check` but airs no voice there);
`scripts/fx-render-test.sh duckdepth` renders it and fails a duck that does not
duck.

**DJ Hot Mix** (`soundtouch`). The Hot Mix tempo stretch is one
`soundtouch` before `cross`, built only while `liquidsoap_hotmix.txt` says
`true` (absent: nothing is built, and every seam renders bit-identical to a
mixer without it, `scripts/fx-render-test.sh hmoff`). The savonet image ships
`soundtouch` (2.4.6 and the 2.5 rolling builds). At x1.0 it is not bit-exact
(within 2 LSB, lag 0 at every track boundary, `hmbypass`). Cost on the live
2.4.6 mixer (mp3 only, 2 CPUs, % of one core, 25 s pink-noise tracks): absent,
the same as before (no seam 8.2 vs 8.4, plain seams 11.6 vs 11.6, every seam a
sweep 14.7 vs 15.2, run-to-run noise); built, one to one and a half points more
(no seam 8.4 to 9.2, plain seams 11.6 to 13.2, sweeps 15.2 to 16.4); every seam
a Hot Mix seam with its bass build (8 s overlap) 20 to 28 at x1.0 or stretched
x0.97, by how many seams a minute holds. One stock 2.4.6 defect touches it,
which `cross.patch` removes (next section). On every upgrade, run the `hotmix`,
`hmbypass`, `hmpots`, `hmoff` and `safelate` checks too.

## The cross patch

Stock 2.4.6 drops samples from the start of a seam's outgoing track when the
seam before it delayed its incoming side
([savonet/liquidsoap#5717](https://github.com/savonet/liquidsoap/issues/5717),
fixed upstream in 2.5 by #5656). Every aligned Hot Mix seam and every
stem-blend clip seam delays its incoming side. `cross.patch` makes `cross`'s
pre-buffer take from its generator only what completes the next frame, so it
keeps no surplus to lose when it retires.

`scripts/fx-render-test.sh subframe` measures it on the mixer's own
`cross_stamps` and `dj_transition`: a Hot Mix seam whose wait is swept, then a
plain seam, finding the outgoing track's samples in the render.

- **Stock 2.4.6:** the second seam's outgoing track loses
  `round(wait × 44100) mod 882` samples, up to 20 ms, when the wait is a frame
  or more. That is 617 samples at the 0.093991 s wait of an 8 s Hot Mix lead,
  and nothing at whole-frame waits. A wait under one frame loses nothing, and
  so does a seam with no delay.
- **The patched build:** nothing is lost in any case, and every other sample of
  every render is identical to stock.

`subframe` states its expectation per binary (`SUBFRAME_EXPECT=present|absent`;
only the stock image defaults to `present`), so it fails if either binary
stops behaving as measured.

Against stock, the patched build changed nothing else measured. `gestures`,
`hmoff`, `hotmix`, `safelate`, `hmbypass`, `hmpots`, `xchain`, `jingleseam`,
`jingledry`, `eqpower` and `loopcheck` print the same figures on both, and
`orphans` (which counts seams for a fixed time) finds no orphaned clock on
either. The image smoke passes on the patched image. `compile.sh` builds from
nothing in about 3.5 minutes (about a minute of it compiling: the CI image ships
the opam dependencies). The broadcast image grows by about 205 MB, because the
new 130 MB executable and its stdlib cache sit over the stock copies.

Moving to a new release: run `scripts/fx-render-test.sh` and
`scripts/stem-seam-test.sh` with `LIQ_IMAGE` set to it, check `radio.liq` with
`liquidsoap --check`, then follow the validation below. `subframe` needs
`SUBFRAME_EXPECT`: `absent` for a release that carries #5656 or this patch.
A release that carries #5656 makes the patch unneeded; check that before
porting it.

## Validation

The [v1.18.0 validation report](../../docs/validation/liquidsoap-1.18.0/README.md)
records published-image identity checks, broadcast and AIO smoke results, and
the shortened endurance comparison. It also lists the checks still unverified.

From the repository root:

```sh
docker build -f docker/Dockerfile.broadcast -t subwave-test/broadcast:smoke .
docker build -f docker/Dockerfile.aio --target liquidsoap \
  -t subwave-test/aio-liquidsoap:smoke .
python3 scripts/liquidsoap-image-smoke.py subwave-test/broadcast:smoke
python3 scripts/liquidsoap-image-smoke.test.py -v
python3 scripts/liquidsoap-resume-fallback.py subwave-test/broadcast:smoke   # resume into another show airs the new fallback
```

The smoke test uses a unique container, an ephemeral loopback port, disposable
state and generated tones. It runs the baked `radio.liq`, checks repeated track
changes, both voice channels and a manual jingle, then decodes non-silent MP3,
Opus, AAC and FLAC captures. It retains logs and per-minute Docker CPU/memory
samples and removes its container on exit, including SIGTERM. Containers default
to 2 CPUs, 512 MiB, 128 processes and bounded Docker logs; `--cpus` and `--memory`
can override those resource limits. It needs Docker, Python 3 and ffmpeg.
It does not start a controller or connect to a music library.

Music gets a 30-second startup allowance. Thereafter the generated tracks must
produce at least three new starts in every 60-second interval, and the latest
`now-playing.json` timestamp must remain at most 30 seconds old. Re-reading an
unchanged marker never refreshes it. Future/backwards timestamps and markers
for anything other than the generated music are rejected. Missing/partially
written files may recover only while the last valid timestamp remains fresh.
Healthy emergency audio cannot satisfy these music-progress checks. The
deterministic CLI tests include the old false-pass case, normal progress and
delayed startup, without needing Docker or sleeping in real time.

The AIO target above validates its Liquidsoap stage, not the complete
AIO application. Full AIO builds remain part of release validation.

Before production rollout, run a 24–48-hour soak with frequent transitions:

```sh
python3 scripts/liquidsoap-image-smoke.py subwave-test/broadcast:smoke \
  --seconds 86400 --evidence-dir /real-disk/new-soak-directory \
  --test-source-sha "$(git rev-parse HEAD)" --image-source-sha BUILD_COMMIT
```

Use a durable supervisor such as a dedicated systemd service for a day-long
run, with stdout/stderr redirected to a persistent log. Do not hold a shared
build/test resource lock for the duration. Give that service a stop timeout and
an independent cleanup action for the unique container name in `status.json`,
so forced termination also removes only its disposable container.

`--evidence-dir` must be new or empty. `status.json` is atomically updated with
the immutable image ID, supplied image/test commit SHAs, runner SHA-256, UTC
start/deadline, resource limits, progress heartbeat, final result and cleanup
status. `stats.jsonl` retains per-minute CPU/memory samples plus track counts
and marker age; `intervals.jsonl` records successful music-progress intervals.
Both Docker and Liquidsoap's file diagnostics are retained and checked during
the run, so a warning cannot disappear unnoticed when Docker logs rotate.
Timestamped clock catch-up warnings inside the same 30-second startup allowance
are retained in `status.json` as `startup_latency_warnings`. Any later warning,
or one whose timestamp cannot be parsed, fails the run. The container uses UTC
for these comparisons. This allows the observed stock and patched cold-boot
catch-up without excusing latency during steady operation.

Review the retained CPU samples for growth and both logs for latency warnings.
Passing the short smoke test or structural regression does not establish
long-uptime production behaviour. Deploy the tested broadcast image during a
quiet period, retain the previous image for rollback and monitor CPU over the
following weeks.
