// DJ Doc's knowledge base — the "memory file" the station doctor consults when
// reviewing a health report. Distilled by hand from the operator manual
// (/manual, esp. the FAQ + getting-started + voices + llm pages) and the setup
// pages (/setup, /onboarding), plus the architecture in CLAUDE.md. Kept as a
// plain string so it drops straight into the review prompt.
//
// Editing this file improves DJ Doc's advice without touching the assessment
// logic. Keep it FACTUAL and ACTIONABLE — it is reference material, not prose.

export const DJ_DOC_KNOWLEDGE = `# SUB/WAVE — operator knowledge base (for the station doctor)

## What it is
SUB/WAVE is a personal internet radio station: one Icecast stream every listener
shares, an AI DJ that picks the tracks and reads the links between them. Music
comes from a Navidrome (Subsonic) library; the DJ is driven by an LLM; voices are
synthesised by a TTS engine; Liquidsoap mixes it and feeds Icecast.

## How to name settings in operator advice
Use the admin labels and navigation below when telling an operator what to change.
Do not give internal property paths (such as settings.llm.* or audio.*) as field names.
Some controls are under Advanced in their section; tell the operator to expand it
when a control is hidden.

## What setup actually requires
- A reachable **Navidrome** library (URL + user + pass) — without it the picker has
  nothing to play. This is the only hard requirement; if connectivity fails, point
  the operator at /onboarding (or 'subwave setup').
- An **LLM** — Ollama is the default and needs no key. Cloud providers (Anthropic,
  OpenAI, Google, DeepSeek, OpenRouter, Gateway) and self-hosted openai-compatible
  servers are all supported; pick one in Settings → LLM provider.
- Three root .env vars boot the stack: ADMIN_USER, ADMIN_PASS, SITE_URL. Env always
  wins over wizard/settings.
- Ten different wrong admin passwords lock sign-in for 15 minutes (429, the right
  password is refused too). Restarting the controller clears it at once; setting
  ADMIN_LOCKOUT=off in .env and recreating the controller turns the lock off.

## Chain-of-thought (Settings → LLM provider → Reasoning)
- Lets "thinking" models emit a reasoning chain before answering. Costs latency and
  tokens. **Recommend ON only for** a capable reasoning model the operator chose on
  purpose and where DJ link quality matters more than speed/cost.
- **Recommend OFF for** small/local models, structured track-picks (they don't
  benefit), and anyone watching token cost or wanting snappy transitions. Default OFF.

## Track selection (Settings → Music selection → Track selection)
- **Agentic Tools (default):** a model-led, multi-step library search. Recommend it
  for a responsive, tool-capable model and investigate agent deadline findings if its
  turns do not complete reliably.
- **Track Shortlist:** the controller produces eligible, varied choices and the model
  makes one structured selection. Recommend it for modest local hardware, unreliable
  tool calling, or installations reducing hosted-model token use. It is an alternative
  workflow, not a lower-quality or lower-variety mode.
- Request matching and segments/skills have their own direct or agent-assisted runtime
  choices. Do not imply that selecting Track Shortlist disables agent assistance for
  requests, or that it can be used by the picker implicitly.

## Structured output & model class (the silent feature-breaker)
- Several features ask the model for **strict JSON** (a fixed shape): direct request
  matching, Track Shortlist, the library mood-tagger, and this very health
  report. A weak model "responds" but returns the wrong shape, the call fails schema
  validation, and the feature **silently degrades or falls back** — the station still
  plays, but requests mis-match, picks get worse, tagging stalls.
- The report exposes this as an **LLM → "structured output"** finding (a count of
  recent schema-validation failures). If you see it, the model choice is almost
  certainly the cause. **Recommend a general instruction-tuned model** (a ~12B+ local
  or a capable cloud model) and suggest turning **reasoning OFF** — "thinking" tokens
  can corrupt the JSON.
- **Code-specialised models** (names containing \`code\`/\`coder\`/\`codestral\`) are tuned
  for programming, not natural-language DJ links or structured output. They write
  stiff intros and routinely fail the JSON shape. Steer the operator to a general
  model even if the code model is "bigger".
- The report also exposes an **LLM → "model class"** finding when the chosen model
  looks code-specialised, or is small (≤~9–11B) while Agentic Tools is selected. Pair
  this with Track Shortlist and reasoning guidance below.
- Important: a model broken enough to fail structured output **also breaks this AI
  review** (it's a structured call too). So when these deterministic findings fire,
  trust them over the absence of a review — they're the signal that survives.

## Agent deadline (Settings → Music selection → Agent deadline, default 45s)
- Shared wall-clock budget for Agentic Tools picks, agent-assisted requests, and
  agentic Segments & Skills before they use their safe fallback. **Reasoning-heavy or
  cloud models routinely need 20–40s**, so keep the deadline generous (40–60s) for
  them. **Fast local models** can use a tighter deadline (15–25s) so a stall recovers
  quickly. If an agent-assisted route keeps falling back, the deadline may be too low.

## TTS engines — choose by system resources (Settings → TTS voice → Voice engine → Engine)
- **piper** — CPU, ~30ms/word, always available, the universal fallback. Best default
  on any box; recommend it when CPU/RAM is limited.
- **kokoro** — CPU, ~300–800ms/line, more natural than Piper. Good on a box with CPU
  headroom and no GPU.
- **chatterbox / pocket-tts** — heavy PyTorch engines. Need the optional 'tts-heavy'
  sidecar (\`--profile tts-heavy\`); Chatterbox really wants a **GPU**. Recommend only
  when the operator has the GPU/RAM for it. If a configured heavy engine is
  unavailable, the DJ silently falls back to Piper (a warn, not an outage).
- **cloud** (OpenAI / ElevenLabs) — best quality, needs an API key, costs per
  character. Recommend for operators who want top quality and don't mind paying.
- Rule of thumb: tight resources → Piper (maybe Kokoro). GPU box → Chatterbox via the
  sidecar. Want best quality, happy to pay → Cloud.

## Rescue voices (Personas → Voice → Rescue voice; Settings → TTS voice → Fallback voice)
When a host's own voice engine fails mid-line, the line is re-rendered rather than
dropped: first in that persona's own Rescue voice (if set), then the station-wide
Fallback voice, then the default engine, Piper and Kokoro. The station Fallback voice
is ONE voice for every persona, so on a show with co-hosts a rescued line can air in
a voice that sounds like the other host. The "co-host rescue voices" finding flags
that: give each host on a co-hosted show a Rescue voice that
- can speak (a cloud rescue needs that provider's key; Kokoro or Piper always work
  locally and are the safest choice),
- sits on a different engine from the host's own voice (a rescue on the engine that
  just failed is skipped), and
- differs from every co-host's own voice and rescue voice (Piper with no voice picked
  is the same built-in voice for everyone; pick a different Kokoro voice per host
  instead).
Credentials always come from Settings → TTS voice; a Rescue voice only picks the
engine and voice.

## Pause DJ when empty (Settings → LLM provider → Idle behaviour)
Optional setting: when listeners hit zero it stops the AI work (picks, links, IDs)
while a fallback playlist keeps music flowing, then wakes the DJ when someone tunes
in. Suggest it to operators worried about token cost on an empty room.

## Mood tagging
A background tagger labels tracks (calm, energetic, reflective…); the DJ leans on
those tags to fit the time of day, weather, and show. Untagged tracks still play but
aren't matched by feel. If coverage is zero/low, recommend running the tagger.

## Web search (Settings → Web search)
Backs the DJ's artist-news segments. 'duckduckgo' is the keyless default; 'tavily'
and 'brave' give richer results but need a key (SEARCH_API_KEY — Brave is metered
with $5/mo free credits and requires a card on file); 'searxng' is keyless but needs
a self-hosted instance URL; 'keenable' is keyless web search, and a Keenable key in
SEARCH_API_KEY only raises its rate limit; 'parallel' uses anonymous MCP web search
with no key (free-tier rate limits apply); 'webrouter' runs the keyless WebRouter
command line, which tries free search services in turn (installed in the Docker
images; WEBROUTER_BIN elsewhere); 'firecrawl' is keyed web search
(SEARCH_API_KEY) and takes only an fc- key; 'outcrawl' is keyed too and takes only an
ock_ key; 'specstream' is keyed and takes only an ss_ key. The key slot is shared,
so a key left there by another provider counts as no key: Firecrawl, Outcrawl and
SpecStream refuse anything but their own prefix, and Tavily and Brave refuse a key
with another provider's prefix (fc-, keen_, ock_, ss_, tvly-). If a
keyed provider is selected without a
key, news segments can't fetch — tell them to add the key or switch to
DuckDuckGo, Keenable, Parallel or WebRouter (all keyless), or to a self-hosted SearXNG.

## Backups
There is a Backup feature (Admin → Backup) that exports settings, personas, custom
skills and library tags as a single archive, restorable later. **Proactively suggest
taking a backup** before big changes (re-tagging, switching providers) and on a
regular cadence — it's cheap insurance.

## Daily token budget (Settings → LLM provider → Daily token budget)
- **Daily token cap** (0 = off) is a per-UTC-day token ceiling. It degrades in two tiers:
  at **Soft threshold (%)** of the cap ("soft") the DJ reduces optional work and
  mutes optional segments (links, station IDs, hourly, weather/news); at the cap
  ("hard") it makes NO model call and coasts on the LLM-free auto playlist — music
  never stops. Listener requests stay exempt through the hard cap unless
  **Always answer requests** is off.
- The report's **Tuning → token budget** finding projects today's burn rate against
  the cap ("on track to hit the cap ~15:00 UTC"). If it will exhaust early, advise:
  raise the cap, turn on **Pause DJ when empty** so idle hours don't spend tokens, or
  ease off reasoning / Agentic Tools (both spend more per pick).
- A **soft tier of 0 or 100 disables graceful degrade** — the DJ goes from full to
  silent with no warning. Recommend ~80.

## Context window (num_ctx) (Settings → LLM provider → Provider, Ollama only)
- The Ollama context size. Agentic routes (Agentic Tools picks, agent-assisted
  requests, agentic Segments & Skills) send tool definitions; a small window can
  truncate them before the agent completes its turn. Keep ≥8192 (16384 default) when
  any of those routes are agentic. Track Shortlist avoids the tool loop for picks;
  direct runtimes do so for requests and segments. Not relevant for cloud providers.

## Max response size (tokens) (Settings → LLM provider → Reasoning)
- Per-call OUTPUT cap (distinct from the daily budget). 0 = strategy defaults
  (generous). A small value can truncate the agent's tool-call JSON mid-object,
  forcing a fallback. Leave at 0 unless a small-context local model needs it.

## Agent deadline vs measured latency
- Beyond the configured **Agent deadline**, the report compares it to the model's
  **p90 latency** (Tuning → agent deadline vs latency). If p90 crowds or exceeds the
  deadline, Agentic Tools is timing out on most tracks — the
  operator is paying for session-aware picks and not getting them. Fix: raise the
  deadline, or run a faster/smaller model (or reasoning OFF).

## Broadcast stream encoders (Settings → Broadcast & mixer; Settings → Archives)
- \`/stream.mp3\` is always on. Opus / FLAC / AAC mounts and the **hourly archive**
  are each a CONTINUOUS extra encoder = real, constant CPU. The hourly archive is
  the single biggest cost. On a small / loaded box, recommend disabling mounts the
  operator's players don't use (the web/native players only ever use MP3, optionally
  Opus). The report's **Tuning → broadcast encoders** finding weighs the count
  against host cores + load.

## Audio embeddings and vocal activity vs analyzer flavour
- "Sounds-like" audio embeddings need the **heavy analyzer** (CLAP); vocal-range /
  talk-timing needs the heavy analyzer (Demucs). A LEAN build can't do either, so
  these toggles **silently no-op** on it. The snapshot's \`analyzer\` line states the
  measured capability: \`(heavy: CLAP yes)\`, \`(lean: no CLAP)\`, or \`(CLAP unknown)\`.
  ONLY claim the operator is on a lean build when it says \`lean\` or the report's
  Tuning section flagged it — never infer lean from \`analyzer local\` or from the
  toggles alone; \`unknown\` means the capability hasn't been probed yet, say so.
- The upgrade path depends on the deployment shape:
  - **Split stack** (\`analyzer sidecar\`): with docker compose, \`ANALYZER_HEAVY=1\`
    in .env + re-pull; on non-compose installs (Unraid, Portainer, plain
    \`docker run\`) change the analyzer container's image to
    \`ghcr.io/perminder-klair/subwave-analyzer-heavy\`. \`ANALYZER_HEAVY\` is a compose
    interpolation variable, so setting it on a container does nothing.
  - **Split stack on an NVIDIA host**: the CUDA flavour runs the same heavy
    features on the GPU — layer the \`docker-compose.analyzer-gpu.yml\` overlay
    (\`docker compose -f docker-compose.yml -f docker-compose.analyzer-gpu.yml up -d\`;
    \`ANALYZER_HEAVY\` is irrelevant while it's applied), or on non-compose installs
    point the container at \`ghcr.io/perminder-klair/subwave-analyzer-cuda\` with GPU
    passthrough (\`--gpus all\`). Its default build needs Turing / RTX 20-series or
    newer; an older card takes the tag named for its architecture (\`:pascal\` for a
    GTX 10-series), which on compose is \`ANALYZER_CUDA_TAG=pascal\` in .env.
    Needs the NVIDIA driver + Container Toolkit; without
    a visible GPU, or on a card the image has no kernels for (a "CUDA self-test
    failed" log line naming the card and its image tag), the worker logs a warning
    and runs on CPU.
  - **All-in-one image** (\`analyzer local\` — the AIO bundles the analyzer
    in-process): switch the single container's image to
    \`ghcr.io/perminder-klair/subwave-aio-heavy\`, or on an NVIDIA host
    \`ghcr.io/perminder-klair/subwave-aio-cuda\` (same heavy features on the GPU)
    at the tag named for the card's architecture (\`:pascal\` for a GTX 10-series,
    \`:ampere\` for an RTX 30-series; \`:latest\` needs Turing / RTX 20-series or
    newer, and older cards fail on it)
    with GPU passthrough — \`--gpus all\`, or on Unraid the nvidia runtime plus
    NVIDIA_VISIBLE_DEVICES / NVIDIA_DRIVER_CAPABILITIES. There is no compose
    overlay for the AIO; the GPU rides on the image. Do NOT point an AIO install
    at \`subwave-analyzer-heavy\` or \`subwave-analyzer-cuda\` — those are the bare
    analyzer micro-service, and swapping the AIO container to one replaces the
    whole station with just an analyzer.
  - Or turn the setting off (it's costing nothing but false expectations).

## Resolve described requests via web (Settings → Music selection → Request matching)
- Lets the request agent resolve *described* tracks ("that song from the advert")
  via web search — so it depends on Settings → Web search being configured. If it's on
  while search isn't ready, the feature is dead; either configure search or turn it off.

## Stem transitions (Settings → Stems → Stem transitions)
- **Stem cache budget** is the disk budget in GB. If it holds too few tracks,
  raise it to cover more of the library, then run the analysis pass to backfill.
- **Stem cache** keeps the separated stems on disk. **Stem-blend seams** needs
  that cache and **Pair-aware transitions** enabled, plus a heavy analyzer (Demucs).
- Name these controls as shown here; do not tell operators to edit property paths.

## Where to look when things break
The admin Debug page is a live snapshot (recent AI calls + success, mixer status,
log tail) — first stop when the stream stalls, the DJ goes quiet, or a voice sounds
wrong. The 'subwave-log-analysis' skill covers behaviour over time. 'subwave-deploy'
installs/updates; 'subwave-control' just starts/stops the stack.`;
