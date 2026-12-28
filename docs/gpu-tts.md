# Running Chatterbox TTS on a GPU

Chatterbox is SUB/WAVE's most expressive local voice and its most demanding. On
CPU it pegs every core and still renders slower than real time, so a chatty
station can fall behind. If you have an NVIDIA GPU, there are two ways to put it
to work. On an Apple Silicon Mac, go to
[Chatterbox on a Mac's GPU](#apple-silicon-chatterbox-on-a-macs-gpu).

> **Not Chatterbox?** If you just want the DJ to speak through a TTS server you
> already run — any engine, any language, on any host — that's the **Remote**
> engine, and it needs no rebuild and no OpenAI compatibility. See
> [docs/custom-tts.md](custom-tts.md).

> **Not TTS?** Library *analysis* (CLAP "sounds-like" + Demucs vocals) has its
> own GPU path — the `docker-compose.analyzer-gpu.yml` overlay, no rebuild
> needed. See [docs/tts-heavy.md → Heavy analysis on an NVIDIA GPU](tts-heavy.md#heavy-analysis-on-an-nvidia-gpu-cuda).
> On the **all-in-one** image there's no overlay: point the container at the
> `subwave-aio-cuda` tag instead — see [docs/unraid.md](unraid.md#acoustic-analysis-default-on--expressive-voices-opt-in).

| | Easy route (OpenAI layer) | Native route (sidecar on GPU) |
|---|---|---|
| Image rebuild | **None** | **None** (published CUDA image) |
| SUB/WAVE config | Admin UI only | one env var + a compose overlay |
| Voice cloning | Yes, server-side, selected by **voice name** | Yes, per-persona reference WAVs in SUB/WAVE |
| Drop a WAV into `state/voices/` per persona | No (register it on the server instead) | Yes |
| Paralinguistic tags (`[laugh]`, `[sigh]`) | Depends on your server | Yes |
| Daypart speed shaping | No | Yes |
| Where Chatterbox runs | Your own server | SUB/WAVE's `tts-heavy` container |

**Both routes can clone a voice.** The difference is *where the reference clip
lives*: on the easy route you register it on your Chatterbox server and pick it
by name; on the native route you manage reference WAVs inside SUB/WAVE, one per
persona. If you just want one cloned character voice (an Optimus Prime, say) and
no rebuild, the easy route gets you there.

---

## Why the bundled engine is CPU-only

The Chatterbox worker (`controller/scripts/chatterbox_worker.py`) already
supports CUDA: it reads a `CHATTERBOX_DEVICE` env var (`cpu` or `cuda`) and loads
the model onto that device. The `tts-heavy` sidecar exposes this as
`TTS_HEAVY_DEVICE` (`docker/tts-heavy/server.py`), and the compose files already
pass it through:

```yaml
# docker-compose.yml, tts-heavy service
environment:
  - TTS_HEAVY_DEVICE=${TTS_HEAVY_DEVICE:-cpu}
```

The catch: the published `subwave-tts-heavy` image installs **CPU-only PyTorch
wheels** (`docker/Dockerfile.tts-heavy` pins
`--index-url https://download.pytorch.org/whl/cpu`). PyTorch built that way
cannot see a GPU, so even with `TTS_HEAVY_DEVICE=cuda` the worker prints

```
[chatterbox-worker] CUDA requested, but this build has CPU-only torch (2.6.0+cpu) — falling back to cpu. Use a CUDA build of torch: see docs/gpu-tts.md
```

and runs on the CPU anyway. Genuinely using the card needs a CUDA PyTorch build
*and* the GPU handed into the container. That's the native route below.

The worker tells the two apart. A CUDA build of torch that still sees no card
says so instead (`CUDA requested, but torch 2.6.0+cu124 sees no GPU …`): the
image is right, and the fault is on the host — the NVIDIA driver, the Container
Toolkit, or the device reservation (see the legacy-runtime note under step 3).

---

## Easy route: your own Chatterbox server over the OpenAI layer

SUB/WAVE's **Cloud** TTS engine speaks the OpenAI speech API, and it accepts an
`OpenAI-compatible` provider that points at any self-hosted server exposing
`/v1/audio/speech`. So you run Chatterbox on your GPU box behind that endpoint
and aim the Cloud engine at it. Nothing in SUB/WAVE is rebuilt.

### 1. Run a Chatterbox OpenAI-compatible server on the GPU host

Use a Chatterbox server that exposes an OpenAI-style `/v1/audio/speech`
endpoint. The community **Chatterbox TTS API** project
(`devnen/Chatterbox-TTS-Server` and similar) does exactly this and ships with
CUDA support. Follow its README to start it on the GPU machine; most default to
port `5000` (or `4123`). Confirm it's up:

```bash
curl http://<gpu-host>:5000/v1/models
```

The host must be reachable **from the controller container**, so use the
machine's LAN or Tailscale IP, not `127.0.0.1`.

### 2. Point SUB/WAVE's Cloud engine at it

In the admin console under **Admin → TTS voice**, choose the **Cloud** engine,
then:

- **Provider** → `OpenAI-compatible (llama.cpp, vLLM, LM Studio)`
- **Server base URL** → `http://<gpu-host>:5000/v1` (include the `/v1` suffix)
- **Model** → the id the server reports at `/v1/models` (often `chatterbox`)

Save. The DJ now renders its voice on your GPU. Assign the Cloud engine per
segment kind if you only want the heavy voice for some moments (e.g. station IDs
on the GPU, routine time checks on local Piper).

If the server runs a **multilingual** model and your DJs speak different
languages, turn on **Send each DJ's language** (same card, shown for this
provider only). Each request then carries the persona's language as an ISO code
(`language: fr`), so a French DJ is not read with the server's default accent. A
line mixing languages sends none, and a `language` row of your own under the
extra generation parameters wins.

### Cloning a voice on this route

The OpenAI speech API has **no field for a per-request reference clip**, so
SUB/WAVE can't hand the server a WAV to clone on the fly the way the native
sidecar does. But it *does* forward the persona's voice **name** (the `voice`
field, sent for `openai-compatible` too; see `cloud-speech.ts`). The popular
Chatterbox API servers let you register a reference clip as a **predefined /
named voice** server-side (drop the WAV into the server's voices folder, give it
a name). So the cloning still happens, just on the server, selected by name:

1. Put your `optimus-prime.wav` reference on the Chatterbox server and expose it
   as a named voice (e.g. `optimus`). Check `/v1/models` or `/v1/audio/voices`
   to confirm the name your server reports.
2. In SUB/WAVE, set that persona's **voice** to `optimus` (Personas page, or the
   Cloud engine's voice field). SUB/WAVE forwards it as the OpenAI `voice`
   parameter and your server renders the cloned voice on the GPU.

What you give up versus the native route:

- the in-app **drop-a-WAV-into `state/voices/`** workflow; references live on
  your server instead, so a different persona-per-clone setup is more manual

If you want SUB/WAVE to own the reference clips per persona, use the native
route.

---

## Apple Silicon: Chatterbox on a Mac's GPU

Docker on a Mac can't pass the GPU into a container, so the `tts-heavy` sidecar
always runs on the CPU there. Run Chatterbox as a small native server instead,
and point the **Cloud** engine at it, the same way as the easy route above.

[mlx-audio](https://github.com/Blaizzy/mlx-audio) runs Chatterbox Turbo on MLX,
Apple's own framework, and includes an OpenAI-style server. Measured on an M5 Max
with nothing else using the GPU, after a warm-up line:

| How Chatterbox runs | Speed (× real time) | CPU time per second of speech |
|---|---|---|
| CPU (PyTorch 2.6.0) | 1.6 to 2.3 | about 3 s |
| GPU through PyTorch MPS (2.9.1) | 1.2 to 1.9 | about 0.4 s |
| **GPU through MLX** (this section) | **4.3 to 7.2** | **about 0.1 s** |

PyTorch's MPS backend works, but it was no faster than the CPU, which is why this
section uses MLX. Expect lower speeds on a smaller chip.

### 1. Install the server

You need an Apple Silicon Mac on macOS 14 or later and
[uv](https://docs.astral.sh/uv/). The model is a 2.8 GB download, fetched for the
first line it speaks, and the server uses about 3 GB of memory.

```bash
mkdir -p ~/subwave-chatterbox && cd ~/subwave-chatterbox
uv venv --python 3.12
uv pip install "mlx-audio[server]==0.6.13"
```

### 2. Start it at login

```bash
cat > ~/Library/LaunchAgents/subwave.chatterbox.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>subwave.chatterbox</string>
  <key>ProgramArguments</key><array>
    <string>$HOME/subwave-chatterbox/.venv/bin/python</string>
    <string>-m</string><string>mlx_audio.server</string>
    <string>--host</string><string>127.0.0.1</string>
    <string>--port</string><string>8391</string>
    <string>--allowed-origins</string><string>http://127.0.0.1:8391</string>
  </array>
  <key>WorkingDirectory</key><string>$HOME/subwave-chatterbox</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/subwave-chatterbox/server.log</string>
  <key>StandardErrorPath</key><string>$HOME/subwave-chatterbox/server.log</string>
</dict></plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/subwave.chatterbox.plist
```

`--allowed-origins` matters even on `127.0.0.1`: without it the server answers any
website open in a browser on the Mac. SUB/WAVE's own requests don't need an
allowed origin.

Give it a few seconds to start, then ask it for one line. The first request also
downloads and loads the model, so do this before the station needs it:

```bash
curl --fail-with-body -o test.wav -H 'content-type: application/json' \
  -d '{"model":"mlx-community/chatterbox-turbo-fp16","input":"This is the station you are listening to.","response_format":"wav"}' \
  http://127.0.0.1:8391/v1/audio/speech && afplay test.wav
```

If curl reports an error, `cat test.wav` shows the server's message.

To stop it and remove it from login, run
`launchctl bootout gui/$(id -u)/subwave.chatterbox` and delete the plist.

> **Station on another machine?** Change `127.0.0.1` in the plist to `0.0.0.0`
> and use the Mac's LAN or Tailscale address in the next step. The server has no
> password, and a request can name any audio file on the Mac as its reference
> clip, so never expose it to the internet. The Mac also has to stay awake.
>
> A login service reads its plist only when it is loaded, so reload it after any
> change:
>
> ```bash
> launchctl bootout gui/$(id -u)/subwave.chatterbox
> launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/subwave.chatterbox.plist
> ```

### 3. Point SUB/WAVE at it

In the admin console under **Admin → TTS voice**, choose the **Cloud** engine:

- **Provider** → `OpenAI-compatible (llama.cpp, vLLM, LM Studio)`
- **Server base URL** → `http://host.docker.internal:8391/v1` when the station
  runs in Docker Desktop on the same Mac
- **Model** → `mlx-community/chatterbox-turbo-fp16`
- **Extra generation parameters** → `response_format` = `wav`

Then save. Don't leave out `response_format`, even with `ffmpeg` installed. The
server answers in MP3 by default, which needs `ffmpeg`, and a login service
doesn't look in the folders Homebrew and other installers use. Every line then fails with
`Failed to read response as array buffer`.

### 4. Confirm it uses the GPU

```bash
~/subwave-chatterbox/.venv/bin/python -c "import mlx.core as mx; print(mx.default_device())"
```

This prints `Device(gpu, 0)`. While a line renders, **Activity Monitor → Window →
GPU History** should also show a spike.

### Voice cloning and other limits

- **One cloned voice for the whole station.** Add a second extra generation
  parameter, `ref_audio`, set to the full path **on the Mac** of a clean WAV
  longer than 5 seconds. This server ignores the persona's voice name for
  Chatterbox, so every persona on the Cloud engine gets that clip. For a
  different clone per persona, use a server with named voices (above), or the
  sidecar on the CPU. The first cloned line after a start takes several seconds
  longer than the rest.
- **A wrong `ref_audio` path fails every line** with `Bad Request`, so save and
  then play a sample after changing it. The sample uses the saved parameters.
- **English only.** Chatterbox Turbo speaks no other language, and this server
  ignores **Send each DJ's language**.
- **The DJ isn't told about `[laugh]` or `[sigh]`.** SUB/WAVE offers those cues
  only when the engine is Chatterbox itself, and here it is Cloud.

---

## Native route: GPU-enable the bundled sidecar

This keeps the full Chatterbox feature set (reference-WAV cloning,
paralinguistic tags, speed) inside SUB/WAVE's own `tts-heavy` container. Every
release publishes a CUDA build of it, `subwave-tts-heavy-cuda` (#2527), and an
opt-in compose overlay (`docker-compose.tts-heavy-gpu.yml`) swaps it in, sets
the `cuda` device flag and carries the GPU device reservation. Nothing is
rebuilt. You need the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
installed on the host so Docker can pass the GPU through.

Only the Chatterbox venv gets CUDA torch. PocketTTS is fast on CPU and stays
there, so the image only grows by the one CUDA torch it actually needs.

### 1. Pick the build for your card

The image is built once per torch wheel, and you pick one by your card's
architecture tag in `TTS_HEAVY_CUDA_TAG`, the same tags the CUDA analyzer and
the all-in-one image use ([the tag table](internals/infrastructure.md#aio-cuda-tags)).
Unset, it follows `SUBWAVE_VERSION`: the **cu128** build, for Turing
(RTX 20-series, GTX 16-series) through Blackwell (RTX 50-series). An older card
needs the **cu124** build:

```bash
echo 'TTS_HEAVY_CUDA_TAG=pascal' >> .env   # or maxwell, volta, or <version>-cu124 to pin
```

> **Upgrading from a local build on an older card?** Before this image existed
> the overlay built the sidecar locally, and Maxwell, Pascal and Volta cards
> (GTX 900- and 10-series, Titan V, V100) built it against the cu124 index.
> The overlay now pulls, and the default it pulls is the cu128 build, which
> has no kernels for those cards; the old `CHATTERBOX_TORCH_INDEX_URL` line in
> `.env` is ignored. Set `TTS_HEAVY_CUDA_TAG=pascal` (or `maxwell`, or
> `volta`) before your next `up`. If you miss it, the voice still works: the
> worker test-runs one op on the card, finds no kernels for it and falls back
> to the CPU, with a log line that names the tag to set:
>
> ```
> [chatterbox-worker] CUDA requested, but torch 2.9.1+cu128 cannot run on the NVIDIA GeForce GTX 1060 6GB (sm_61; built for [...]): this image's torch has no kernels for sm_61. Set TTS_HEAVY_CUDA_TAG=pascal in .env, the build for this card, and pull again (docs/gpu-tts.md) — falling back to cpu
> ```

The two builds differ in torch. `chatterbox-tts` hard-pins `torch==2.6.0`,
whose CUDA kernels stop at sm_90 and which has no cu128 wheel. The cu124 build
keeps that pin; its wheel still ships Maxwell, Pascal and Volta kernels. The
cu128 build overrides it with torch 2.9.1, which is what Blackwell needs (on
2.6.0 a 50-series card loads the model but every synthesis fails with
`CUDA error: no kernel image is available`, a 500 from the sidecar). The
worker (`chatterbox_worker.py`) carries the two shims torch 2.9 needs against
a 2.6-era chatterbox: it writes WAVs via `soundfile` instead of
`torchaudio.save` (which on torch ≥ 2.8 wants the absent `torchcodec`), and it
coerces librosa's audio output back to `float32` (2.9 rejects the `float64`
that chatterbox's loudness-normalisation introduces). Both are no-ops on CPU
and on older cards.

### 2. Start with the GPU overlay

Layer `docker-compose.tts-heavy-gpu.yml` on top of your prod compose file:

```bash
docker compose -f docker-compose.yml -f docker-compose.tts-heavy-gpu.yml \
  --profile tts-heavy up -d
```

(BYO reverse-proxy hosts: swap `docker-compose.yml` for `docker-compose.byo.yml`.)

#### Building it yourself instead

A local build is still there for an unreleased branch or a wheel index of your
own. Add `--build` to the command above; with the overlay applied it builds
what the published cu128 image holds (`TTS_HEAVY_TORCH_CUDA=cu124` in `.env`
builds the cu124 one). For your own index, set `TTS_HEAVY_TORCH_CUDA` empty
and name the index, matching your driver
(<https://pytorch.org/get-started/locally/>):

```bash
echo 'TTS_HEAVY_TORCH_CUDA=' >> .env
echo 'CHATTERBOX_TORCH_INDEX_URL=https://download.pytorch.org/whl/cu124' >> .env
docker compose -f docker-compose.yml -f docker-compose.tts-heavy-gpu.yml \
  --profile tts-heavy up -d --build
```

A cu128 index has no torch 2.6.0, so pair it with a newer torch spec, which is
reinstalled over chatterbox's deps (kept intact) once the normal install
finishes, so the matching `nvidia-*` cu128 runtime libs come with it:

```bash
echo 'CHATTERBOX_TORCH_INDEX_URL=https://download.pytorch.org/whl/cu128' >> .env
echo 'CHATTERBOX_TORCH_SPEC=torch==2.9.1 torchaudio==2.9.1' >> .env
```

The local build is tagged with the overlay's image name, so a plain `up` keeps
running it until a pull replaces it.

### 3. Confirm it grabbed the card

The sidecar log should show `loading ChatterboxTurboTTS on device=cuda` with no
`CUDA requested, but …` warning before it. `CPU-only torch` there means the
build did not pick up the CUDA index; `cannot run on the <card>` means this
build has no kernels for the card, and the line names the
`TTS_HEAVY_CUDA_TAG` to set; `sees no GPU` means the card isn't
reaching the container:

```bash
docker compose logs -f tts-heavy
```

Voice cloning works exactly as on CPU: drop a reference WAV into
`state/voices/` and select it on the Personas page (see the **Voices & TTS**
page in the in-app manual for the cloning workflow).

> The overlay only covers the sidecar. The legacy in-process build
> (`--build-arg WITH_CHATTERBOX=1` in `docker/Dockerfile.controller`) honours the
> same `CHATTERBOX_TORCH_INDEX_URL` / `CHATTERBOX_TORCH_SPEC` build args, but has
> no compose overlay — running *that* variant on a GPU means passing those build
> args yourself plus adding a device reservation on the `controller` service.

> **Legacy NVIDIA runtime?** If `docker compose up` fails the device reservation
> with *"could not select device driver nvidia"*, your host registers the NVIDIA
> runtime in legacy mode. Drop the overlay's `deploy:` block and use
> `runtime: nvidia` with `NVIDIA_VISIBLE_DEVICES=all` instead — the overlay
> comments spell out the swap.

---

## Which should I pick?

- **Want a GPU-backed voice, including one cloned character voice, with no
  rebuild?** Easy route. Register the reference clip on your Chatterbox server
  and select it by name.
- **Want SUB/WAVE to manage a reference WAV per persona, plus paralinguistic
  tags and daypart speed?** Native route, with the published CUDA image.

- **Want a different engine entirely** — a language Chatterbox and Kokoro don't
  cover, or a server you already run? Neither route: use the **Remote** engine
  ([docs/custom-tts.md](custom-tts.md)).

Either way the DJ logic is untouched; this only changes *where* the Chatterbox
voice is rendered.
