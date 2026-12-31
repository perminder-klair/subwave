# Custom skills

For an operator introduction to conversations, temporary guests, Look Ahead and
show-airing memory, see [the skill features guide](skill-features-guide.md).

SUB/WAVE's **skills** are the things the AI DJ does *between* tracks — a weather
check, a headline, a dig on the song playing. The built-in ones ship as
read-only templates under `controller/src/skills/builtins/<kind>/` and are
**seeded as full, editable skills** — both `SKILL.md` **and** `tool.mjs` — into
`state/skills/<kind>/` on first boot. From then on `state/skills/` is the single
place skills load from: a built-in is just a pre-installed skill, no different
from one you add yourself, so you can change what it says, which feed it reads,
**and how it fetches its data** — without touching the codebase. Add entirely new
skills the same way: from the admin UI, or by dropping a folder into
`state/skills/`.

> **TL;DR — want a brand-new segment?** Open **/admin/skills → New skill**, fill in
> a name, a brief, and a cooldown, then **Create skill**. It writes
> `state/skills/<slug>/SKILL.md` for you (and arrives **disabled** — enable it when
> you're happy). Custom skills can also be **edited** and **deleted** from the same
> page. The form can also point the skill at an RSS/Atom feed (see
> [Feeds without code](#feeds-without-code)); anything else it should fetch is a
> `tool.mjs` disk-drop (see [tool.mjs (optional)](#toolmjs-optional) below).

> **TL;DR — News reads UK/BBC and you want something local?** Open
> **/admin/skills → News → Edit**, paste your own RSS feed URL and rewrite the
> brief, then Save. (Or edit `state/skills/news/SKILL.md` directly and hit Rescan.)

This borrows the *format* of [Anthropic's skills](https://github.com/anthropics/skills)
— a `SKILL.md` with YAML frontmatter and a markdown body, plus optional code —
but **not** their meaning. A SUB/WAVE skill provides a between-track **spoken segment**, or its data tool
can prepare a show through **Episode preparation skill**. (You can't drop in `anthropics/skills/pdf` and have it do
anything — those manipulate documents.)

## Layout

```
state/skills/
  moon-phase/
    SKILL.md      # frontmatter (→ metadata) + body (→ the DJ's brief)
    tool.mjs      # OPTIONAL: a data fetcher, wrapped as a tool the DJ can call
```

Copy-ready examples live in [`docs/examples/skills`](./examples/skills) —
copy a folder into `state/skills/` and hit **Rescan** in the admin Skills page:

- [`random-artist-pick`](./examples/skills/random-artist-pick) prepares an artist spotlight show. Select it as the show's **Episode preparation skill**.
- [`moon-phase`](./examples/skills/moon-phase) — the small end. No settings, no
  network, no memory: it works out the lunar phase from the date and returns it.
- [`sunset`](./examples/skills/sunset) — the other end. Operator settings
  (`configFields`), a call out to a public API, and `state` so it marks the
  sunset once a day rather than every time it fires. Fill in its coordinates in
  the edit sheet before it will say anything.
- [`todoist`](./examples/skills/todoist) — the same shape against an
  **authenticated** API: the DJ picks one outstanding task off your Todoist list
  and dares the room to go and do it before the next record ends. Put
  `TODOIST_API_TOKEN` in the root `.env` — the whole file is passed into the
  controller, so any key you add there reaches `process.env` — then set the
  filter in the edit sheet. Each task is burned on read for the rest of the day,
  so it nudges rather than nags.

## SKILL.md

```yaml
---
name: moon-phase          # the slug / "kind" (defaults to the folder name)
label: Moon phase         # human label in /admin/skills (defaults to title-cased name)
cooldown: 6h              # hard min gap between autonomous firings — "90m" | "6h" | "2d" | "45" (bare = minutes)
cron: 0 * * * *           # OPTIONAL: fire on a fixed schedule instead of/alongside the cooldown gate (see below)
cronOnly: true            # OPTIONAL: with a cron: set, withhold this skill from random autonomous picks entirely
cohosts: true             # OPTIONAL: host + every active guest each speak in their own voice (see below)
voiceEngine: remote       # OPTIONAL: this skill's own TTS voice, with voiceId and voiceProvider (see below)
window: any               # "any" (default) | "commute" — only offered during commute hours
context: time, festival   # OPTIONAL: which "right now" fields this segment may mention (see below)
requiresKey: SOME_API_KEY # OPTIONAL: env var the skill needs; if unset, the skill stays inert
feed: https://…/rss.xml   # OPTIONAL: an RSS/Atom feed this skill reads before it speaks (see below)
feedMaxItems: 10          # OPTIONAL: how much of that feed to read per fire (1-50, default 10)
feedMaxAgeDays: 7         # OPTIONAL: skip feed items published longer ago (1-365 days)
feed2: https://…/rss.xml  # OPTIONAL: a second (and feed3: a third) feed, merged with the first
toolDescription: ...      # OPTIONAL: how the DJ-facing tool is described
---
The markdown body is the DJ's brief for this segment. Keep it tight: what to
say, in what tone, and — importantly — when to stay silent. The agent reads
this verbatim. One short sentence on air is the norm.
```

Only a **non-empty body** is required; every frontmatter key has a default. The
body becomes the per-segment briefing the DJ agent follows (the same role the
inline `desc:` strings play for built-in skills) and the description shown in the
admin UI.

The block is parsed as **real YAML**, so the ordinary things work: inline `#`
comments like the ones above, quoted values (`label: "Tonight: the moon"`), and
lists written either way —

```yaml
tags: [late-night, factual]
# ...is the same as...
tags:
  - late-night
  - factual
# ...is the same as...
tags: late-night, factual
```

Values are read as text whatever their YAML type, so `feedMaxItems: 6` and
`feedMaxItems: "6"` are identical. Nested maps have no meaning here and are
ignored. A block that isn't valid YAML — most often an unquoted colon in a
value — still loads, read with the old line-by-line parser, and logs a warning
naming the file.

### `feed:` — feeds without code

<a id="feeds-without-code"></a>

A `feed:` line is a **fetch**, not a note to yourself. Any skill that declares
one — with or without a `tool.mjs` — gets a `skill_<name>` tool the DJ calls
before it writes the line, and the items land in the prompt as that segment's
source data:

```yaml
---
name: giveaway
label: Giveaway watch
cooldown: 30m
feed: https://contest.example.com/state.rss
feedMaxItems: 10
---
The feed is the current state of the contest — report on who is already in it
rather than inventing a new name. Say nothing if it is empty.
```

The generated tool is the one the built-in News skill used to hand-roll, so
every feed skill gets the same behaviour:

- **RSS 2.0, Atom and RDF/RSS-1.0** all parse — namespaced tags
  (`<dc:title>`, `<content:encoded>`) and CDATA included.
- `feedMaxItems` (1–50, default 10) caps how much of the feed is read per fire.
  With `feed2`/`feed3` it is read from each feed, and a fire offers no more than
  that many items in total. The next fire moves on to the ones left, so a low
  value still reaches every feed. The merged list holds at most 60 items, taken
  round-robin: three full 50-item feeds offer 60 of their 150, then report that
  every item has aired until new ones appear.
- `feedMaxAgeDays` (1–365, default no limit) drops items published longer ago
  than that, before `feedMaxItems` counts them. Search feeds need it: Google News
  ignores its own `when:7d` on a long query and mixes in items months old, which
  the DJ would otherwise present as news. Undated items are kept.
- Every item the feed dates reaches the DJ with its day in the station's timezone
  (`published: 2026-10-30`), so it can tell news from history. A feed that gives
  a day and no clock keeps that day as written. This is on for every skill the
  generated tool serves, with no key to set; an undated item simply carries no
  date. A skill with its own `tool.mjs` passes on what its code returns.
- `feed2` and `feed3` add further feeds. They are fetched together and merged
  round-robin, so a busy feed cannot crowd a quiet one out, and a headline that
  appears in two of them is offered once. One of them failing, taking more than
  6 seconds, or answering with something that isn't a feed (a pasted site URL, a
  challenge page) is skipped while another answers, with a warning in the log
  naming the feed and the error (once, until it recovers). If the feeds that answered have no items, the
  failure is reported as the fetch error, as with a single feed, naming every
  feed that failed by its key (`feed2: News feed HTTP 500`); all of them failing
  does the same and stands the segment down. Only the log carries a feed's host
  and path: the error can reach the model, and a path or query can hold a token.
- Items are **burned on read**: at most 6 fresh items reach one segment, and the
  next fire offers the ones after them rather than repeating. That memory is
  per-skill and lives for as long as the controller runs.
- A fetch that fails or times out stands the segment down instead of letting the
  DJ invent one — the same grounding rule every data-backed skill follows. So
  does a feed with **nothing fresh left**: once every item has aired, or when the
  feed has no items at all, the tool returns `{ available: false }` rather than
  an empty list, and **Run now** or a `cron:` reports that it stood down instead
  of ordering a line with nothing in it. Set `requiresData: false` if your skill
  would rather write from its brief.

The knobs show up in the skill's **/admin/skills → Edit** sheet as *Feed URL*,
*Max items*, *Max age · days*, *Second feed URL* and *Third feed URL*, so a feed
can be added, changed or cleared without touching disk.

> Only an `http:` or `https:` URL creates the tool. Anything else is logged as a
> warning naming the skill and leaves it prompt-only — a `feed:` line must never
> quietly do nothing.

A skill that ships its own `tool.mjs` keeps it: the generic feed tool fills the
gap, it never displaces a fetcher you wrote. If you want feed items *and*
something else, read `config.feed` yourself via
`services.fetchHeadlines` (see the table below).

`feedMaxAgeDays`, `feed2` and `feed3` are read by the generated tool only. On a
skill with its own `tool.mjs` they do nothing unless that code reads them, and the
loader logs a warning naming them. That includes **News on a station first booted
before feeds moved out of it** (#1616): its `state/skills/news/tool.mjs` is still
the old hand-written fetcher, so these keys have no effect there and its items
reach the DJ with no `published` date. **Reset to default** on the skill removes
that file. It also restores the shipped `SKILL.md`,
so set your feed and any other edits again afterwards.

### `cohosts: true` — one contribution from every host

`cohosts: true` turns the skill from one DJ line into a co-hosted discussion. It
uses the **active scheduled show's roster**: the show's host followed by every
resolved `guestPersonaIds` co-host. The separate `cast: tool` option below allows temporary segment guests. The
existing enable toggle and persona assignment remain keyed to the host.

The discussion follows the number and order of turns requested in the skill
brief, up to 16 turns. Every selected presenter must speak at least once, in
their own character, as one coherent conversation. Do not put labels
such as `Mara:` in the brief or returned speech: speaker identity is structured
metadata, and each contribution is rendered through that persona's own TTS
configuration and fallback. The clips are pre-rendered as a complete exchange
before any reaches air, then played back-to-back rather than mixed.

A co-hosted skill only runs while an active show has a host and at least one
resolved guest. Autonomous selection withholds it on a solo/off-show hour; its
cron logs `requires a co-hosted show`; **Run now**, MCP and programme use stand
down with that same reason before any model or TTS work — reported, not an
error, exactly like a data-backed skill that found nothing to say. Ordinary
skills, including ones with no `cohosts` field, keep the existing one-speaker
path.

If the skill has a `tool.mjs`, the co-hosted discussion gathers its data the same
way every other segment does: the skill's own tool loop when `llm.segmentRuntime`
is `agentic`, and a code-driven fetch plus one structured call when it is
`direct` (for models that aren't trusted with tool loops). Data-backed skills must
obtain usable source data before anyone speaks; `{ available: false }` or a tool
error stands the whole exchange down instead of letting several personas amplify
an invented fact.

Set it in the admin editor with **Co-hosted discussion**, or in frontmatter:

```yaml
---
name: case-discussion
label: Case discussion
cohosts: true
---
Find one well-sourced historical case and have the hosts discuss the outcome and
investigation. Give every host a distinct perspective; do not write name labels.
```

### `voiceEngine:` / `voiceId:` / `voiceProvider:` — the skill's own voice

Absent everything, a skill airs in the on-air DJ's voice. Set `voiceEngine`
(with `voiceId`, and `voiceProvider` for cloud) and it always speaks in its
own, through the same engine and voice picker personas use (`/admin/skills →
Edit → Voice`, with a sample button to audition before saving). Only the voice
changes: the segment is still the speaker's, at the speaker's own loudness and
pace.

```yaml
---
name: early-bulletin
label: Early bulletin
cooldown: 3h
voiceEngine: remote
voiceId: newsreader
---
```

`voiceId` follows the same rules as a persona's voice, per engine:

| `voiceEngine` | `voiceId` | Empty means |
| --- | --- | --- |
| `piper` | an `.onnx` filename in the voice folder | the built-in voice |
| `kokoro` | a Kokoro id such as `bf_isabella` | not allowed |
| `chatterbox` | a `.wav` clone reference in the voice folder | the built-in voice |
| `pocket-tts` | a built-in id such as `alba`, or a `.wav` clone reference | `alba` |
| `gemini` | a Google voice name | the station's Gemini voice |
| `remote` | whatever id your remote server understands | its default |
| `cloud` | the provider's voice id | not allowed, except on `openai-compatible`, where the server picks |

`voiceProvider` is read only for `cloud`: `openai` (the default), `elevenlabs`,
`fish-audio` or `openai-compatible`.

The admin form refuses a voice that breaks these rules. A hand-edited
`SKILL.md` is read leniently instead, so the skill still loads:

- An unknown `voiceEngine` reads as no override, and the skill speaks in the
  DJ's voice.
- A blank `voiceId` for ElevenLabs or Fish Audio also reads as no override,
  because neither has a default voice to fall back on. A blank OpenAI voice is
  `alloy`.
- Any other voice the engine can't use is reset the way a persona's would be:
  a bad Kokoro id becomes `bf_isabella`, a bad PocketTTS voice becomes `alba`,
  and a bad Piper or Chatterbox file, a path among them, becomes the built-in
  voice.

If the chosen engine is unavailable when the skill airs, the line is read by
the station's fallback or default voice instead.

A co-hosted skill ignores its voice: every contribution speaks in its roster
persona's own voice. A voice does not travel through the community catalog,
because clone references and server-specific ids are station-local, but a zip
export carries it, arriving disabled for review like everything else.

### `context:` — what the segment is allowed to mention

`context:` is a comma-separated allow-list of the "right now" fields the DJ may
weave into this segment. Valid fields:

| field | what it surfaces |
| --- | --- |
| `date` | day of week and season; the day and month too only for a skill whose subject is the date (below) |
| `clock` | local clock time, plus weekend / late-night / commute tags |
| `time` | the daypart and its vibe (e.g. "morning, productive") |
| `weather` | current conditions in the forecast's own words ("mainly clear", "light rain showers"), temperature, and the on-air location unless the DJ prompt template drops `{location}` |
| `festival` | the named festival, if today is one |
| `show` | the scheduled show on air, if any |
| `listeners` | how many people are tuned in |

**Leave `context:` off and the segment gets the default profile: everything
*except* `weather`.** This is deliberate — ambient weather stapled to every
break made the DJ comically weather-heavy ([#471](https://github.com/perminder-klair/subwave/issues/471)).
Weather now reaches air through the dedicated **weather** skill, which is
cooldown- and change-gated, rather than as filler everywhere.

**The full date is kept for the hourly time check.** Every other spoken line,
segments included, is handed the weekday but not the day of the month or the
month, so the DJ stops reading the date out in every break. The built-in
`curiosity` ("on this day") and `album-anniversary` skills are about the date
and still get it. A skill of your own that needs it (a holidays or
anniversaries segment) asks with a frontmatter line:

```yaml
fullDate: true
```

`fullDate: false` takes it away from a built-in.

Tick `weather` back on for a skill where it's genuinely topical — e.g. a
commute-conditions segment:

```yaml
---
name: commute-conditions
label: Commute conditions
window: commute
context: time, clock, weather
---
A quick word on what the drive looks like right now — lean on the weather and
the hour. One sentence; skip it if nothing's notable.
```

You can also set this from the admin UI: **/admin/skills → Edit** shows a
tick-box per field. An empty selection resets the skill to the default profile.

### `cron:` — fire on a fixed schedule

`cron:` is an OPTIONAL standard 5-field cron expression (`"0 * * * *"` = top of
every hour, `"*/30 * * * *"` = every 30 minutes); a leading seconds field is
accepted too (`"0 0 8 * * *"`). When set, the scheduler registers a dedicated
timer for that skill and fires it when the expression matches, bypassing
the cooldown and the DJ's frequency floor. Leave it blank (the default) and the
skill only airs through the normal cooldown / frequency-gated segment tick.

**With Talk only between tracks on** (`djTalkOnlyBetweenTracks`, the Station
voice card in the admin TTS section), a cron fire waits for the next track
boundary like every scheduled segment, solo and co-hosted alike. The station has
one boundary slot, so a fire that finds it already taken (another segment
rendered and waiting for it, or another skill's cron still writing for it)
stands down before it writes anything, and the booth log says so. It is **not
retried**: the skill next speaks at its next cron tick, so a sparse expression
such as `10 */2 * * *` that loses its boundary stays quiet for two hours. With
the switch off a cron speaks the moment it matches, as it always has.

The expression runs in the station's own timezone (Settings → Station), so a
`cron: 0 8 * * *` fires at 8am local time wherever the station is configured to
be, not the container's UTC clock. Changing the station timezone re-registers
every skill cron immediately — no restart, no rescan. A skill can carry both a
`cooldown:` and a `cron:` — the cooldown still applies to any *autonomous*
firing from the segment tick, while the cron timer ignores it.

An expression saved through the admin UI (or installed from the community
catalog) is **refused** if it isn't one the scheduler can run, with the error on
the field. One typed into `SKILL.md` by hand is logged and skipped instead, so a
typo costs the skill its timer rather than stopping it loading — the admin
editor flags it the next time you open that skill.

Set it from the admin UI too: **/admin/skills → Edit → Cron timer**.

**A cron speaks whenever it has something to speak from.** This is the thing to
get right before adding one. The autonomous segment tick asks the agent whether
to air at all, and silence is a first-class answer it takes whenever the data is
dull or unchanged. A cron takes the same path as **Run now**, which is *forced*:
the segment is required to produce a line, and the model is not offered a "stay
silent" option.

The one exception is the case where there is nothing to write from. If your
skill has a data tool — its own `tool.mjs`, or the one a
[`feed:`](#feeds-without-code) line generates — and it returns
`{ available: false }` or fails, or the DJ never calls it, the run **stands
down** rather than airing a line anyway: nothing airs, and the reason is logged
(and returned to **Run now** as `aired: false`). Without that, a skill handed no
facts can only invent them — which is exactly what the web-search skill did when
a search came back empty
([#1412](https://github.com/perminder-klair/subwave/issues/1412)).

**The same rule covers every run**: Run now, a cron, a programme feature, a
co-hosted discussion and the autonomous tick. On the autonomous tick the
station drops a line the DJ wrote without usable data
([#2757](https://github.com/perminder-klair/subwave/issues/2757)). The built-in
weather skill alone may skip its tool, because the current reading is already in
its prompt.

Opt out with
`export const requiresData = false` when your skill writes its own material and
`{ available: false }` merely means "no external item this time" — that is what
the built-in `curiosity` does.

On the autonomous pool-mode tick, grounded `{ available: false }` results are
skipped before the LLM call and logged with the selected skill. In agent mode
the DJ calls the tool itself, so the check runs on the finished line. Either
way the scheduler then backs that skill off in memory for the shorter of its
configured cooldown or 15 minutes, so an empty source does not consume retrieval
work again on the next five-minute tick. Successful-air cooldowns remain separate.

So a cron suits a skill that is worth hearing at a fixed moment every time — a
morning bulletin, a sign-off, a running joke tied to a particular hour. It still
suits a skill that speaks *only when something is notable* less well: it fires
on the clock rather than on the news, so it will keep asking at 8am whether
there is anything to say. It just no longer makes something up when the answer
is no. The example skills in
[`docs/examples/skills`](examples/skills) ship without a `cron:` for that reason
— `moon-phase` is meant to skip an unremarkable gibbous, and `sunset` tracks a
time that moves through the year, so pinning it to a fixed clock reading would be
wrong in a different way. Leave those on `cooldown:` and let the director decide.

`todoist` is the one that goes either way, which is why its frontmatter carries
the line commented out: on `cooldown:` it is a nudge that turns up when it turns
up, and with `cron: 0 8 * * *` + `cronOnly: true` it becomes a fixed morning
alarm that never fires at random. Pick the one you actually want to hear.

**Daylight saving.** A normal daily cron survives a clock change: `cron: 0 8 * * *`
fires once at 08:00 local on the spring-forward day, the autumn day, and every
ordinary day, which is the whole point of running in the station zone. Two edge
cases fall out of the scheduler and are worth knowing about:

- On the **autumn** change, the hour that repeats (in the UK, 01:00–01:59) is
  skipped: a `*/10` cron fires 19 times that day instead of 25, and an hourly one
  misses a single beat. Nothing fires twice, which is the safer direction — the
  same guard that drops the hour is what stops the duplicate.
- On the **spring** change, a cron pointed at a time that does not exist that day
  (again in the UK, anything in 01:00–01:59) simply does not fire, silently.

So avoid pinning a skill to the small hours if it genuinely has to run every day,
and expect a once-a-year gap otherwise. This is `node-cron` 3.x behaviour rather
than anything SUB/WAVE decides, and it applies to every cron in the scheduler,
not only skill timers.

**A cron timer is not the same override as "Run now".** Pressing **Run now** is
an explicit operator action and fires whatever it names. A timer firing on its
own is autonomous, so it stands down exactly where the normal segment tick
does: the station voice switch is off (`tts.enabled: false`, "music only"), a
programme episode is on air, nobody is listening, the daily LLM token budget is
spent — and, because they're rules about the skill itself, if the skill is
**disabled** or isn't assigned to the **on-air DJ**. That last pair matters for
an imported skill: a zip import or a community install arrives disabled pending
your review, and a `cron:` line in it does not air anything until you enable it.
Each stand-down is written to the booth log with its reason, since a silent
timer is otherwise undiagnosable.

**A `cron:` timer is a second trigger, not a replacement one.** By default the
skill stays eligible for the normal autonomous segment tick too, off-cooldown,
same as any other skill — so a skill written around a specific moment (e.g. a
running joke tied to 7:10) can still fire at a random moment in between. Set
`cronOnly: true` to withhold it from that random selection entirely; it then
airs ONLY when its cron timer ticks (or via **Run now**, which always bypasses
every gate). `cronOnly` on its own, without a `cron:` expression, means the
skill never fires autonomously at all.

For a **new** skill the `name` must be a lowercase slug that isn't a built-in kind
(`weather`, `news`, `now-playing-dig`, `curiosity`, `album-anniversary`, `library-deep-cut`,
`web-search`). Naming a folder after a built-in kind instead *edits* that built-in —
see [Editing the built-in skills](#editing-the-built-in-skills). Bad frontmatter is
logged and skipped — it never crashes the controller.

## tool.mjs (optional)

If present, the default export is wrapped as an [AI SDK](https://sdk.vercel.ai)
tool the segment director can call **before** writing the line. This is the
**exact same mechanism the built-ins use** — the seven shipped skills are just
directories with a `SKILL.md` and a `tool.mjs`, loaded the same way as yours.

```js
export default async function (ctx, state, services, config, input) {
  // ctx      — the moment: { time, weather, festival, dominantMood, clock }
  // state    — cross-tick dedup memory (persists between firings)
  // services — the curated station facade (see below)
  // config   — this skill's own SKILL.md frontmatter (e.g. a custom `feed:`)
  // input    — the agent's values for your declared `inputs` (see below); {}
  //            when you declare none
  // Return any JSON-serialisable object. The `{ available: false }` convention
  // tells the agent there's nothing worth airing right now.
  return { available: true, foo: 'bar' };
}

// OPTIONAL: a richer tool description shown to the agent (else a generic one).
export const description = 'Fetch X for the … segment.';

// OPTIONAL: gate the whole skill on a runtime condition — when this returns
// false the skill is never even offered (e.g. no search provider configured).
export const ready = (services) => services.searchReady();

// OPTIONAL: opt out of the grounding rule. By default a skill with a tool
// STANDS DOWN on every run, the autonomous tick included, when this tool
// returns `{ available: false }` or throws, or the DJ never calls it — no data,
// no segment, rather than an invented one. Set this to false when your skill
// writes its own material and `{ available: false }` just means "nothing
// external this time".
// An operator can settle it per install with a `requiresData:` frontmatter line,
// which wins over this.
export const requiresData = false;

// OPTIONAL: agent-steerable parameters — a flat { name: description } object of
// string params. The agent may pass a value or null for each; handle null by
// falling back to your own default (see the web-search built-in's `query`).
// Without this export the tool is zero-arg, which small models handle best —
// only declare inputs the agent genuinely benefits from steering.
export const inputs = { query: 'what to search for; null for the default dig' };

// OPTIONAL: operator knobs — the settings this skill gets its own fields for in
// /admin/skills. Values are stored in this skill's OWN SKILL.md frontmatter and
// arrive back as `config`, so there's nothing else to wire up. Declaring them
// HERE (rather than in the controller) is what makes a copy of the skill keep
// its settings: a duplicate copies tool.mjs verbatim, name and all.
export const configFields = {
  endpoint: { type: 'url',    label: 'Status API', placeholder: 'https://…/status.json' },
  maxRows:  { type: 'number', label: 'Rows to read', min: 1, max: 50, integer: true },
};
```

> **You don't need a `tool.mjs` for a feed.** A `feed:` line in the frontmatter
> is enough — see [Feeds without code](#feeds-without-code) below. Write a
> `tool.mjs` when the skill needs something a feed can't give it.

**`configFields` reference.** A flat `{ key: { … } }` map, up to 8 entries per
skill. Each entry takes:

| field | meaning |
|---|---|
| `type` | `text` (default), `url` (http/https only), or `number` |
| `label` | the form label; derived from the key when omitted |
| `placeholder` / `hint` | optional form affordances |
| `min` / `max` / `integer` | `number` only — bounds, and whether fractions are refused |

Keys must be `letters, digits, _` starting with a letter, and can't shadow a key
the editor already owns (`name`, `label`, `cooldown`, `cron`, `cronOnly`,
`cohosts`, `context`, `window`, `requiresKey`, `tags`, `toolDescription`,
`brief`). A malformed declaration is
narrowed away rather than breaking the skill — the skill still loads and airs, it
just shows no settings. A bad *value* is the opposite: the save fails loudly with
a 400 rather than dropping the knob you just set.

You don't have to declare a knob to use one — a tool can read any frontmatter key
off `config`. Declaring it is what gets you a form field instead of a hand edit.
Either way the editor preserves keys it doesn't own, so a hand-authored line
survives a save from the admin form.

### `services` — the station facade

The one way a tool reaches the world, so built-in and custom skills run on
identical footing. It's read-mostly (no settings writes, no secrets):

| call | what it does |
|---|---|
| `services.searchWeb(query, opts?)` | web search via the configured provider (DuckDuckGo / Tavily / Brave / SearXNG / Keenable / Parallel / Firecrawl / Outcrawl / SpecStream). `opts.recency` (`'day'`, `'week'` or `'month'`) narrows to recent pages where the provider can. `opts.objective` is a sentence or two on what the search is for, which only Keenable reads (to rank results) and Keenable logs: write it from facts your tool already holds, never from a listener's words |
| `services.searchReady()` | `true` when a search provider is usable |
| `services.nowPlaying()` | the track on air — `{ artist, title, album, year, id }` or `null` |
| `services.recentPlays(hours)` | play-log dedup sets `{ ids, keys }` over the last *hours* |
| `services.library.getArtist(id)` / `.getAlbum(id)` / `.searchArtists(name, opts?)` | Navidrome/Subsonic reads |
| `services.onThisDay()` | Wikipedia "on this day" events for today |
| `services.fetchHeadlines({ feedUrl?, maxItems?, maxAgeDays?, deadlineMs?, requireFeed? })` | fetch + parse an RSS/Atom/RDF feed (what `feed:` uses) into `{ title, description, published? }` items. `published` is an ISO time, or a bare `YYYY-MM-DD` when the feed gives a day and no clock. `deadlineMs` replaces the 15 s default with a limit that covers the body too, and `requireFeed` throws on a 200 that isn't a feed instead of returning no items |
| `services.recall.seen(key)` / `.remember(key)` | durable, cross-restart dedup ledger |
| `services.log(msg)` | append a line to the station event log |
| `services.weatherOutlook()` | the next six hours of the station's forecast — `{ nextHours, notes, kinds }`: one row per hour (`inHours`, where 0 is within the hour, `conditions`, `temp`, `rainChancePct`), plain-English notes such as "rain likely in about 3 hours (70% chance)" or "light drizzle possible in about 5 hours", and `kinds`, what each note is about without its timing (`rain-likely`, `clearing`, `cooler`, …), for telling a new note from a standing one. Empty, with `kinds: null`, when no forecast is known or the last one is over an hour and a half old (an Open-Meteo outage). No extra fetch: it reads the forecast `ctx.weather` came from, aged to the moment you call it |
| `services.weatherNews({ condition, kinds }, state)` | whether that reading is news against the skill's `state`: `{ skyChanged, outlookChanged, withdrawn }`. The sky is the condition. The outlook is news only when it says something the last weather segment didn't: a note whose timing moved is not news, nor a temperature note, nor rain going from possible to likely, nor a note that has gone, except rain (or snow, or thunderstorms) the last segment promised that is no longer coming, for which `withdrawn` holds a note to add to your outlook ("rain no longer expected in the next 6 hours"). It is the same check the station's segment gates make, so a weather tool that reports through it can't call news what the station would not air |

Every skill's `tool.mjs` is **timeout-guarded (8 s)** and any throw degrades
cleanly to "no data" — a slow or broken skill can never hang the between-track
tick. This applies to the seeded built-ins too (their network calls — search,
RSS, on-this-day — must finish within 8 s or that tick simply yields no segment).
With no `tool.mjs`, the skill is pure generation: the DJ writes from the brief
alone.

**Where the line lands.** A segment is written some seconds before it airs, so
the DJ is told where its line will land on the track on air: while it is still
playing, as it ends, or after it (with **Talk only between tracks** on, a line
waits for the change into the next song). A line about the track is then worded
as a back-announce when it lands at the end, rather than as an intro. The
built-in `now-playing-dig` goes one step further. It isn't offered in a track's
last minute or so (the LLM timeout plus 20 seconds, never more than 65 seconds),
because its line would land over the next song. If your model often takes longer
than 45 seconds, a line can still land later than planned. A dig waiting for a
change airs only at the change out of the track it's about: if a link, or
waiting for the singer to come in, pushed it to a later change, it's dropped.
**Run now** still airs it, worded for where it lands.

> **Security.** A `tool.mjs` runs operator-supplied code inside the controller
> container, and `services` lets it spend your search-provider quota and read
> your library — the same trust model as a locally-installed Claude Code skill.
> Only drop in code you've read and trust. A `tool.mjs` you place on disk
> yourself is loaded on the next scan whether or not the skill is enabled —
> enabling only decides whether it airs. Code that arrives from somewhere else
> (an [imported zip](#zip-export--import) or a [restored backup](#restoring-a-backup))
> is held back until you review it.

## Editing the built-in skills

The 7 built-ins — `weather`, `news`, `now-playing-dig`, `curiosity`, `album-anniversary`,
`library-deep-cut`, `web-search` — ship as read-only templates under
`controller/src/skills/builtins/<kind>/` and are **seeded** into
`state/skills/<kind>/` — both `SKILL.md` and `tool.mjs` — the first time the
controller boots. After that they're ordinary editable skills: edit the brief /
cooldown / label / `context:` in `/admin/skills`, and edit the **`tool.mjs` on
disk + Rescan** exactly as you would for a skill you wrote. The seeded files carry
a `context:` line showing each built-in's current fields — `weather` ships with
weather ticked on, the rest with the default (no-weather) profile.

How a built-in still differs from a skill you add:

- **Enabled by default.** A built-in airs out of the box; a *new* skill starts in
  the discovered-but-disabled state until you enable it.
- **Can't be deleted, only disabled.** Toggle it off to silence it. If you delete
  its folder on disk, the seeder restores it (both files) on the next boot.
- **Reset to default.** `/admin/skills → <built-in> → ↺ Reset to default`
  overwrites both `SKILL.md` and `tool.mjs` from the shipped template. This is the
  way back from a broken edit — and the way to pull in a newer image's `tool.mjs`
  (the seeder never overwrites a file that already exists, so a shipped fix only
  reaches an existing install when you reset).
- **`now-playing-dig` gets one extra lookup on DuckDuckGo.** DuckDuckGo's free
  answers know names, not keywords, so when the dig's `services.searchWeb` finds
  nothing there, the controller looks the song on air up by name and returns its
  entry if there is one. This applies to your edited copy too. No other skill or
  provider gets it.

> The seeder never clobbers a file that already exists, so your edits survive a
> restart and an upgrade. Only **Reset to default** (or deleting the file on disk)
> brings the shipped version back.

### News: swapping the feed

News is an ordinary feed skill (see [Feeds without code](#feeds-without-code)):
**/admin/skills → News → Edit** carries a feed field and a max-items field,
stored as two frontmatter keys and editable on disk just as well.

```yaml
---
name: news
label: News headlines
cooldown: 45m
feed: https://www.npr.org/rss/rss.php?id=1001
feedMaxItems: 10
---
Read one fresh headline in a single sentence — keep it conversational, in the
station's voice. Skip a headline that is dull or stale; silence is fine.
```

`NEWS_FEED_URL` / `NEWS_MAX_ITEMS` in `.env` only *seed* this file on the very first
boot. Once `state/skills/news/SKILL.md` exists, **the file wins** — change the feed
there (or in `/admin/skills`), not in `.env`.

**Running a second news source** is just another skill with another `feed:` line
— no export/rename dance, and nothing to copy.

> Stations first booted before this was generic still have the old
> `state/skills/news/tool.mjs` on disk, and keep running it — same behaviour,
> its own copy of the same fetch. **↺ Reset to default** on the News skill
> removes it and moves that install onto the shared path.

## Lifecycle

- **Discovered but disabled.** A freshly dropped skill shows up in
  `/admin/skills` toggled **off**. It cannot air autonomously until you enable
  it there. Merely dropping a folder never puts unreviewed content on air —
  but a hand-placed `tool.mjs` is still *loaded* (its module code runs) on
  every scan, so only put code there you've read.
- **Held for review.** A `tool.mjs` that came in a zip import or a backup
  restore is written as `tool.mjs.pending`, which the loader never imports.
  The skill shows **code to review** and can't air until you open it with
  **Edit**, read the source, and choose **trust and load** (renames it to
  `tool.mjs` and loads it) or **Discard code**.
- **Loaded at boot**, and on demand via the **Rescan state/skills** button on
  the admin Skills page (`POST /api/dj/skills/rescan`). Rescan picks up new
  folders and edits to `SKILL.md` / `tool.mjs` without a controller restart.
- **Persona ownership still applies.** Like built-in skills, a custom skill only
  fires autonomously when it's enabled *and* assigned to the persona on air
  (Personas page). **Run now** is an operator override that bypasses the toggle,
  the persona assignment, the frequency gate, and the cooldown. A co-hosted skill's active host-plus-guest roster requirement is not
  bypassed.

## Sharing skills

Three ways to move a skill between stations, sorted from most-reviewed to
most-direct.

### The community catalog

`/admin/skills` has a **Community** button (next to **New skill**) that lists the
[community catalog](community.md) — skills (plus personas and shows) contributed
by other operators. It's fetched **live** from the
[`getsubwave/community`](https://github.com/getsubwave/community)
repo, so it isn't tied to your controller version. **Install** copies one into
`state/skills/` as an ordinary custom skill — **disabled on arrival**, for you to
read before it airs. The catalog is **prompt-only by contract**: no `tool.mjs` is
ever shipped or written, so installing from it never runs third-party code. A
catalog skill may still declare a [`feed:`](#feeds-without-code), which is a URL
rather than code: install writes it into the skill's own `SKILL.md`, the modal
shows which site it reads, and you can change or clear it like any other feed.

### Sharing your own

Any **prompt-only** custom skill (no `tool.mjs`) shows a **Share to community**
button. It opens a prefilled GitHub Issue Form in the
[`getsubwave/community`](https://github.com/getsubwave/community)
repo; a bot validates the slug, reserved names, and context fields, then opens a
one-file PR adding `skills/<slug>/SKILL.md` to the catalog — no fork, no code.
Once a maintainer merges it, the catalog rebuilds and it goes **live on every
station shortly after — no release, and no image pull needed**, because every
station fetches the catalog live (see [`docs/community.md`](community.md)). A skill
that carries a `tool.mjs` can't be shared this way; use a zip.

The bot also stamps **provenance** into the frontmatter it writes:
`submittedBy` (the GitHub login that filed the issue), `dateAdded` (when it first
entered the catalog), and `dateModified` (each time the PR is refreshed).
`dateAdded` is preserved across issue edits — only `dateModified` moves — so an
approved skill keeps its original credit line. The Community modal shows this
under each entry ("by @who · added … · updated …").

### Zip export / import

For a direct operator-to-operator handoff, the skill edit sheet has **↓ Export**
(`GET /api/dj/skills/:slug/export`) that streams a `.zip` of `SKILL.md` plus
`tool.mjs` if present. The **Import .zip** button in the Community modal
(`POST /api/dj/skills/import`) takes it back in, deriving the slug from the
bundle's `name:`.

> **A zip may carry code, and none of it runs on import.** Unlike the reviewed
> catalog, an imported `.zip` can include a `tool.mjs`. The skill arrives
> **disabled**, and the tool is written as `tool.mjs.pending` — not loaded, not
> evaluated, its `ready()` never called. The skill shows **code to review**
> until you open its edit sheet, read the source and either **trust and load**
> it or **Discard code**. Trusting sends back the SHA-256 of the source you were
> shown, so a file that changed in between is refused rather than loaded
> unread. (Hardened against zip-slip; 5 MB upload cap, 8 MB uncompressed, only
> `SKILL.md` + `tool.mjs` are extracted. Reserved names and re-imports are
> rejected. A `name:` with capitals, such as `My-Skill`, installs as
> `my-skill`, and the `name:` line is rewritten to match.)

The review is also an API, for scripting it:

| Route | |
| --- | --- |
| `GET /api/dj/skills/:slug/tool/pending` | `{ source, sha256, bytes }` of the held code |
| `POST /api/dj/skills/:slug/tool/trust` | body `{ "sha256": "…" }` — renames it to `tool.mjs` and reloads; `409` if the file changed since you read it. Admin password only: an operator token gets `403` `password-only` |
| `DELETE /api/dj/skills/:slug/tool/pending` | discards it without loading it |

### Restoring a backup

A station backup carries `state/skills/`, and a restore puts each skill's
`SKILL.md` back (replacing the one on disk — restoring means replacing).
Code is treated like an import: a `tool.mjs` that is byte-identical to the one
already live, or to the template a built-in ships in this image, is written as
is; any other is held as `tool.mjs.pending` for review, and a skill that
already had trusted code keeps running it until you trust the new one. Only
`SKILL.md` and `tool.mjs` are restored from a skill folder; a folder whose
name isn't a valid skill slug, or that shadows a reserved name, is skipped.
The restore response lists what was skipped and which skills wait for review.

## Prepare an artist spotlight show

A show's **Episode preparation skill** runs its `tool.mjs` before automatic music
selection. The controller saves the result for that airing and supplies its
research to the DJ. An artist result also restricts both selection routes (Agentic
Tools and Track Shortlist), the pool fallback, and `auto.m3u` to that artist's catalogue.

1. Copy [`random-artist-pick`](./examples/skills/random-artist-pick) into
   `state/skills/random-artist-pick/`.
2. Open **Admin → Skills**, click **Rescan**, and enable the skill.
3. Allow `random-artist-pick` in the show's host persona's skills list.
4. Open **Admin → Shows**, edit the show, and select **Artist spotlight preparation**
   under **Episode preparation skill**. Save the show.
5. Give the show a topic such as “Explore the chosen artist's records using the
   prepared sources.” Enable **Programme** for an opening, feature, and sign-off.

Use the folder slug `random-artist-pick` for `preparationSkill`. A skill name in
free-text instructions does not execute the skill. **Feature segment skill** is
a separate spoken segment and cannot be the preparation skill too.

The prepared subject survives a controller restart and the four-hour DJ session
roll. Consecutive scheduled hours of the same show share one result, including
across midnight. A takeover has its own result. Returning from a takeover resumes
the scheduled airing's choice. A show scheduled for the entire week starts a new
preparation at Sunday midnight in the station timezone.

The current subject and failures appear in the show editor. **Retry preparation**
retries a failed tool before it has selected a subject. An accepted subject stays
fixed until the next airing, even if you change or remove the configured skill.
**Retry catalogue** checks the saved artist again after a catalogue failure;
it never runs the preparation tool or chooses another artist.

### Preparation result contract

The existing tool signature stays `tool(ctx, state, services, config, input)`.
Preparation invokes that tool directly with an empty input. It creates no speech
and does not ask a model to choose a tool. `state` starts empty for preparation;
the controller owns the saved result.

Return this shape for a successful preparation:

```js
{
	available: true,
	subject: 'Library artist name',
	data: { facts: [], sources: [] },
	music: { type: 'artist', artistId: 'exact-Navidrome-artist-id' }
}
```

`subject` is required and limited to 160 characters. `data` is JSON, limited to
32 KB. The DJ receives at most 6,000 characters of that data. `music` is optional;
without it, the prepared subject affects speech while normal music selection
continues. Unsupported music types and missing artist IDs are refused.

Return `{ available: false, reason: '...' }` when no subject is available. Tool
errors and invalid output leave ordinary broadcasting available. Automatic tool
retries are limited to two attempts, at least one minute apart. Catalogue lookup
has its own two attempts and keeps the already selected artist. A failure after
the catalogue was ready keeps the research but returns to emergency ordinary
selection until the catalogue is available again. The editor reports that loss
of the artist restriction.

The skill remains subject to its enabled setting, host allowlist, and readiness
check. Its spoken co-host requirement does not apply to preparation. While the
show owns this skill for preparation, the segment director, skill cron, and
programme features cannot automatically run it again. Manual **Run now** remains
an operator override. Listener and manual track requests also remain overrides.

The artist restriction keeps playlist exclusions, blocklists, duration limits,
and strict playlist intersections. Usual artist-spacing rules yield to the
artist spotlight. Track deduplication and repeat protection still apply, with
repeat protection sized to the available artist catalogue. The example chooses
artists with at least two distinct tracks so the queue can rotate them.
Membership uses exact track artist or lead album artist IDs. This includes
collaborations released under the chosen artist, even when Navidrome assigns
their combined track credit a different ID. A guest credit alone is insufficient.

`services.library.randomArtist({ minDistinctTracks: 2 })` samples canonical
Navidrome artist-index IDs with enough distinct tracks in the library mirror,
including untagged tracks. Without a suitable mirror, it
tries up to five artists from Navidrome's artist index. Research is optional in
the example: no search results means the DJ must stick to supplied library facts.
Existing custom tools that return arbitrary data need this result envelope to
serve as preparation skills.

### Show skill notebook

Add `notebook: show` to SKILL.md frontmatter for controller-owned memory scoped
to this skill and the current show airing. It survives restarts and starts fresh
for the next occurrence. The writer receives the committed topic and recent
contributions automatically; a tool can read them with `services.notebook.read()`.
Generation proposes `memoryUpdate` separately from speech, and the controller
commits each update only when its associated turn reaches air.

The file is `notebook.json` alongside the skill's other files. Tools must not
write it. Skill exports omit runtime memory; station backups include committed
memory. Default programming without a scheduled show or takeover has no show
notebook and stands down. Resuming the same interrupted scheduled occurrence
resumes its notebook; a takeover has a separate one.

#### Memory update contract

The controller supplies the output schema in the same generation call as speech.
An aired segment returns a `memoryUpdate` object separately from `text` or `lines`:

```json
{
  "topic": { "value": "Can a cover change how you hear the original?", "turn": 1 },
  "contributions": [
    { "turn": 2, "contributor": "A listener", "summary": "A different arrangement can reveal a melody." }
  ]
}
```

The first topic must be spoken verbatim in its referenced turn. Once committed,
it is fixed for the airing; later updates normally use `"topic": null`. Turn
references are 1-based: solo speech has only turn 1, while discussions reference
the returned lines. Record only new opinions actually voiced in this segment;
introductions, invitations and repeated questions are not contributions. Empty
contribution arrays are valid. Do not copy previous notebook history into updates.
Fictional contributors require explicit permission in the skill brief. A quoted
contributor must be named in the referenced speech; a presenter’s own opinion
may use that turn’s full persona name without a spoken self-introduction. Name
matching ignores case, punctuation and a leading “Listener” label. An exact
contributor-and-summary duplicate in retained history or the current update is
rejected; a new opinion from the same contributor is allowed. These checks do
not detect paraphrased repetition or establish that an opinion matches its summary.

Limits are 500 characters for the topic, 100 for a contributor and 240 for a
summary, with at most 16 new contributions per segment. The notebook retains the
latest 24 summaries and a cumulative count, across at most 16 airing entries.
Invalid updates prevent playback; structural validation cannot establish whether
a valid summary truthfully describes its referenced speech.

Each turn commits when the mixer confirms that its clip started, so partially
aired discussions remember only confirmed turns. Only one run per skill/airing
may generate or wait for air; its lease expires after 20 minutes or at the end
of the airing. Restarts recover confirmed receipts and rendered unpublished
turns. A published turn with uncertain delivery is not replayed automatically.
Already published audio cannot be recalled.

#### Inspect or reset memory

Admin-authenticated `GET /dj/skills/<skill>/notebook` returns `{notebook, pending}`
for the current airing. A tool reads a snapshot with `services.notebook.read()`;
this returns null outside a notebook-enabled run, including a tool's `ready()`
check. Tools must not write the file or generate their own memory summaries.

To reset the current airing, send `POST /dj/skills/<skill>/notebook/reset` with
`{"expectedOccurrenceId":"<notebook.occurrence.id>","expectedRevision":3}`, using
the values returned by GET. A changed airing or revision is rejected. Corrupt
files fail closed; an explicit reset with
`{"expectedRevision":0,"discardCorrupt":true}` moves the corrupt file aside and
resets its memory. Skill saves and rescans do not reset notebooks. There is no
notebook reset UI.

### Special guests from the prompt

Enable **Co-Hosted Discussion** and add one standalone line to the prompt body:

```text
Special guest: <Full Persona Name>
```

Replace `<Full Persona Name>` with the full name of a persona in your own
station. The name must resolve to one existing persona (an exact persona ID also works).
Matching names is case-insensitive. The controller keeps the current host and
scheduled guests, then adds the special guest without duplicating them. The
show roster is unchanged; this also runs on a solo show. Prompt-selected casts support at most four participants. Use the rest of the
prompt to specify the number and order of turns (up to 16) and the guest's role.
A fifth host reaction is allowed; there is no fixed alternating sequence.
For an enforced sequence, use one numbered list whose steps start with `Host`,
`Special guest` or an unambiguous participant name, for example:

```text
1. The host asks for a joke.
2. The special guest gives the setup.
3. The host asks why.
4. The special guest gives the punchline.
5. The host reacts.
```

The controller resolves these steps once and validates the exact turn count and
speaker order before playback. Changing the list changes the enforced sequence;
the model still writes the dialogue in one call. Invalid or ambiguous speaker
steps stand down. Without a speaker-labelled list, the conversation remains
free in structure within the 16-turn limit. Recent speech is repetition context,
not a previous exchange to continue.

Missing, ambiguous or host-identical guests, empty names and multiple directive
lines stand the segment down. Fenced examples, quotations and ordinary prose
mentions do not invite anyone. The directive is active only when Co-Hosted
Discussion is enabled. If a tool returns an explicit `speakerIds` list, that
list takes precedence, including over an invalid or unresolved prompt guest.
For a tool-selected cast without a prompt directive, use `cast: tool` below.
No additional model call is needed to resolve the participant.

### `cast: tool` — temporary segment guests

This opt-in frontmatter setting uses the existing exchange renderer with a cast
chosen by the operator's trusted `tool.mjs`. The controller fetches the data
once before generation in either segment runtime. The result must include
`speakerIds`: one to four distinct existing persona IDs identifying the cast;
the prompt determines their speaking order.
The current host need not be included; a solo guest promo can use one other persona. Unknown IDs or unusable data stand the segment down. A one-person
cast uses the simple `air`/`text` output contract, then delivers a normal solo
contribution; a larger cast uses structured speaker lines and produces one
conversation using the selected personas’ own souls and TTS voices.
A tool can also return `turnCount` (an integer from 1 to 16) as a suggested
length when the prompt does not specify a structure. The prompt takes priority.
All discussions follow the prompt's turn count and order, with every selected
presenter speaking at least once and a ceiling of 16 turns. Solo casts still
use a single speech segment.
The show roster is unchanged. A scheduled guest is only included if the tool
explicitly requests them. Host skill ownership, enablement, cooldown and
Sub/Shows eligibility still apply; a solo show can use this option.

This is separate from `cohosts: true`, which still uses the full scheduled
roster. Tools should request only the participants needed for their segment;
the model cannot choose additional speakers. Put the intended roles and format
in the skill brief and returned data. `cast: tool` is preserved when saving in
the skill editor; it currently has no dedicated UI switch.

### Persona lookup for skill tools

`services.personas.find(nameOrId)` returns only `{id, name}` for an exact ID or
a unique case-insensitive name; missing or ambiguous names return null.
`services.personas.onAirHost()` returns the current host identity or null.
The controller, rather than the tool, resolves the full souls and voices.
A future random-guest tool can choose from names or IDs and use the same lookup.

Choose names or IDs from the operator's own roster, or expose a setting in the
skill for the operator to supply them. Shared skills must not depend on a
particular station's persona names or IDs. For a prompt-only discussion, use
the Special Guest directive above instead of a tool. No separate guest switch
or dropdown is needed.

### Look Ahead schedule data

The `docs/examples/skills/look-ahead` skill provides editable instructions and
a data tool for later-today show teases. `services.schedule.laterToday()` reads
the station’s local day, resolves scheduled occurrences and accepted Sub/Show
plans, and returns only prepared future shows beyond the next scheduled show.
It never generates a plan. A live takeover suppresses the schedule it covers;
a show resuming after the takeover uses its effective resumption time.

Each entry includes its exact title, local start time, host and guest identities,
and editorial brief. Solo segment runs bind the actual speaking persona into
the service, including guest voice rotation and manual speaker overrides.
`speakerRole` is `host`, `guest`, `neither` or `unknown`; first-person wording
must follow that identity, not the current programme’s host. Co-hosted exchanges
use the returned presenter identities for each voice.

The example tool selects up to two shows, preferring occurrences not previously
offered to this skill, then the least recently offered shows in this skill’s
cross-tick state. Rotation resets on a new local date; cross-tick ordering also
resets on a controller restart or skill reload. Durable recall still preserves
first-offer preference across restarts. Markers record tool offers, not
confirmed airings. The prompt requires both selected shows to be mentioned,
with exact supplied start times and no relative day or time-of-day wording. With no qualifying shows it returns `available: false`.
Look Ahead uses `cast: tool`. Normally the current host teases both selected
shows. With `GUEST_PROMO_PERCENT` (default 33) in `tool.mjs`, it instead picks
one selected show with a different host. Only that upcoming host voices the
promo, and only their show is returned as source data. There is no current-DJ
introduction or second show in promo mode. The upcoming host receives their own
soul and voice. With no different host available, the current DJ delivers the
full tease. Change the constant to 0 for current-DJ teases only, or 100 for
promos whenever possible. This setting is intentionally absent from the UI.
Only the shows actually returned are marked as offered for rotation.

Look Ahead requests `speechFormat: 'look-ahead'`: one model call returns flat
`firstSummary` and `secondSummary` fields, each bound to that source show's
brief. The controller inserts each show's exact time, title and cast in source
order. Promo mode supplies only one show. Summaries containing broadcast-time
claims are rejected before TTS. This keeps facts out of free-form announcement
writing; no extra summarisation or show-generation call is needed.

Overlapping manual requests for the same skill return 409 while its generation
or delivery is still running. They do not start a second generation.

`lookAheadStamp` is a controller-created schedule fingerprint. The tool must
return it unchanged. Segment wrappers carry it into speech metadata, and the
queue rechecks it immediately before publishing rendered audio, including
deferred speech. A changed title, brief, cast, start time, next-show position
or station-local date drops the stale tease. The check conservatively covers
the whole remaining schedule; an unrelated upcoming edit may also invalidate
it. Look Ahead remains ordinary speech rather than reserving a pause-and-talk
silence, so stale audio can be dropped safely. Speech already committed to the
mixer cannot be recalled.

To install, copy the example’s `tool.mjs` beside your editable SKILL.md, rebuild
the controller with this schedule service, then rescan Skills. The tool reports
not ready on older controllers. Enable it station-wide and assign it to the
DJs who should use it. For Sub/Show slots, include it in Sub/Shows’ eligible
skills too. Installation does not enable or run it automatically.

### Sub/Show Talking Point

The bundled `sub-show-talking-point` skill is installed automatically with both
SKILL.md and tool.mjs, but is **disabled by default**, including after upgrading
an existing station. Its source lives in
`controller/src/skills/builtins/sub-show-talking-point`. Enable it in Skills,
choose which DJs run it, and permit it in Sub/Shows' eligible skills if that
list is restricted. Installation does not add persona assignments. An existing
"all skills" persona choice retains its normal meaning. Explicit enabled states,
assignments and edited files survive upgrades; missing files alone are restored.

It provides a grounded co-hosted discussion using the current brief's explicit `Talking point (optional thread):`
label and `services.nowPlaying()`. Its tool returns `available: false` when the
label, identified track, track-level genres or direct genre wording connection
is missing. If queue metadata lacks genres, it reads the current album and uses
only the song with the exact current track ID. It rechecks the on-air track ID
after collecting metadata. No search or invented examples are used.

The relevance check is deliberately conservative text/genre matching, not audio
analysis or a semantic guarantee. General musical questions with no matching
genre wording will stand down. An admitted genre connection does not establish
instruments, lyrics, credits or history; the brief requires a second stand-down
if the question needs unsupported facts, and prohibits naming any other track
or artist. It uses the normal on-air cast, with at most two turns per persona;
solo shows skip through the existing co-host eligibility rule. With
`requiresData: true`, unavailable tool results also stand down on manual runs.

Its brief welcomes subjective taste, discovery, listening habits and hypothetical
associations, while allowing occasional persona-led differences of opinion.
It does not require a debate or agreement at the end. Hypothetical reactions do
not license invented memories or factual claims about the current recording.
