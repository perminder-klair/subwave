import ManualPage from './ManualPage';
import ManualFigure from './ManualFigure';
import CodeBlock from "@/components/CodeBlock";

export default function CustomSkills() {
  return (
    <ManualPage
      eyebrow="MANUAL · 06"
      title="Custom skills."
      intro="The things the DJ does between tracks (a weather check, a headline, a dig on the song playing) are skills. Seven ship built in, and you can edit any of them or add your own, from the admin Skills page or by dropping a folder into state/skills, with no code changes to the station."
      current="/manual/skills"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">WHAT A SKILL IS</p>
        <h2>One thing: a between-track line.</h2>
        <p>
          A SUB/WAVE skill is a single between-track <em>spoken segment</em>: the DJ
          glances at something, then either says one short line over the music or stays
          quiet. The format borrows from{' '}
          <a href="https://github.com/anthropics/skills" target="_blank" rel="noreferrer">
            Anthropic&rsquo;s skills
          </a>{' '}
          (a <code className="bs-code-inline">SKILL.md</code> with YAML frontmatter and a
          markdown body, plus optional code), but the meaning is narrower. These don&rsquo;t
          process documents or run tasks; they decide what the DJ says next.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">THE LAYOUT</p>
        <h2>A folder under state/skills.</h2>
        <p>
          Drop a folder into <code className="bs-code-inline">state/skills/</code>. It needs a{' '}
          <code className="bs-code-inline">SKILL.md</code>; an optional{' '}
          <code className="bs-code-inline">tool.mjs</code> lets the segment look at live data
          before the DJ speaks.
        </p>
        <CodeBlock>{`state/skills/
  moon-phase/
    SKILL.md      # frontmatter (→ settings) + body (→ the DJ's brief)
    tool.mjs      # OPTIONAL: a data fetcher the DJ can call`}</CodeBlock>
        <p>
          Two ready-to-copy examples ship in the repo under{' '}
          <code className="bs-code-inline">docs/examples/skills/</code>:{' '}
          <code className="bs-code-inline">moon-phase</code> is the small end (no settings, no
          network, it works the lunar phase out from the date), and{' '}
          <code className="bs-code-inline">sunset</code> has operator settings, calls a
          public API and remembers what it already said. Copy a folder into{' '}
          <code className="bs-code-inline">state/skills/</code> and hit <strong>Rescan</strong>{' '}
          on the admin Skills page.
        </p>
        <p>
          Prefer not to touch disk? The admin <strong>Skills</strong> page has a{' '}
          <strong>New skill</strong> button that writes the{' '}
          <code className="bs-code-inline">SKILL.md</code> for you, and lets you edit or
          delete custom skills in place. It&rsquo;s prompt-only (frontmatter plus the brief);
          a <code className="bs-code-inline">tool.mjs</code> data fetcher is still added on
          disk + Rescan.
        </p>
        <ManualFigure
          src="/screenshots/admin-skills.webp"
          alt="The admin Skills page: buttons for the community catalog, New skill and Rescan, a search row, then a card for each skill with its brief, cooldown and assigned DJs, a Run now button and an on/off switch"
          caption="The admin Skills page. Custom ones carry a CUSTOM tag; each card shows its brief, its cooldown, and how many DJs may run it. Run now fires one on demand, ignoring both."
          width={2732}
          height={2048}
        />
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">SKILL.md</p>
        <h2>Frontmatter, then the brief.</h2>
        <p>
          The frontmatter sets the skill&rsquo;s metadata; the markdown body <em>is</em> the
          brief the DJ follows: what to say, in what tone, and when to stay silent. Only a
          non-empty body is required; every key has a sensible default.
        </p>
        <CodeBlock>{`---
name: moon-phase          # the slug (defaults to the folder name)
label: Moon phase         # label shown in admin (defaults to a title-cased name)
cooldown: 6h              # min gap between auto firings — "90m" | "6h" | "2d" | "45" (minutes)
cron: 0 8 * * *           # OPTIONAL: also fire on a fixed schedule, station time
cronOnly: true            # OPTIONAL: with a cron, never fire at random too
cohosts: true             # OPTIONAL: active host + guests, each in their own voice
voiceEngine: remote       # OPTIONAL: speak in this engine, not the DJ's (see below)
voiceId: newsreader       # OPTIONAL: the voice on that engine; empty = its default
voiceProvider: openai     # OPTIONAL: for voiceEngine: cloud only (default openai)
window: any               # "any" (default) | "commute" — commute hours only
context: time, festival   # OPTIONAL: "right now" fields it may mention (see below)
requiresKey: SOME_API_KEY # OPTIONAL: env var the skill needs; unset → stays inert
feed: https://…/rss.xml   # OPTIONAL: a feed to read before speaking (see below)
feedMaxItems: 10          # OPTIONAL: how much of it per fire (1–50, default 10)
feedMaxAgeDays: 7         # OPTIONAL: skip items older than this (1–365 days)
feed2: https://…/rss.xml  # OPTIONAL: a second feed (feed3: a third), merged
---
If tonight's moon is at a notable phase, work it into one short, in-character
line, the way a late-night presenter might glance out the window. Skip it when
the phase is unremarkable.`}</CodeBlock>
        <p className="text-muted">
          For a <em>new</em> skill the <code className="bs-code-inline">name</code> must be a
          lowercase slug that isn&rsquo;t a built-in kind; naming a folder after a built-in
          <em>edits</em> that one instead (see below). Bad frontmatter is logged and
          skipped, and never crashes the station.
        </p>
        <p className="text-muted">
          <code className="bs-code-inline">context:</code> is an allow-list of the &ldquo;right
          now&rdquo; fields the DJ may weave in: <code className="bs-code-inline">date</code>,{' '}
          <code className="bs-code-inline">clock</code>, <code className="bs-code-inline">time</code>,{' '}
          <code className="bs-code-inline">weather</code>, <code className="bs-code-inline">festival</code>,{' '}
          <code className="bs-code-inline">show</code>, <code className="bs-code-inline">listeners</code>.
          Leave it off and the skill gets everything <em>except</em> weather, which stays with
          the dedicated weather skill so the DJ doesn&rsquo;t staple the forecast to every break.
          Tick it back on (in the frontmatter, or per-field on the admin Edit sheet) where
          it&rsquo;s genuinely topical.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">FEEDS WITHOUT CODE</p>
        <h2>A <code className="bs-code-inline">feed:</code> line is a fetch.</h2>
        <p>
          Give any skill a <code className="bs-code-inline">feed:</code> URL — in the
          frontmatter, or as <strong>Feed URL</strong> on its Edit sheet — and the DJ fetches
          it before writing the line. The items arrive as that segment&rsquo;s source data,
          and the skill gets its own{' '}
          <code className="bs-code-inline">skill_&lt;name&gt;</code> tool. No{' '}
          <code className="bs-code-inline">tool.mjs</code> needed; News works exactly this way.
        </p>
        <CodeBlock>{`---
name: giveaway
label: Giveaway watch
cooldown: 30m
feed: https://contest.example.com/state.rss
feedMaxItems: 10
---
The feed is the current state of the contest — report on who is already in it
rather than inventing a new name. Say nothing if it is empty.`}</CodeBlock>
        <ul className="bs-list">
          <li>
            <strong>RSS 2.0, Atom and RDF</strong> all parse, namespaced tags and CDATA
            included.
          </li>
          <li>
            <code className="bs-code-inline">feedMaxItems</code> (1–50, default 10) caps how
            much of the feed is read per fire. With{' '}
            <code className="bs-code-inline">feed2</code> or{' '}
            <code className="bs-code-inline">feed3</code> it is read from each feed, and a
            fire offers no more than that many items in total; the next fire moves on to
            the ones left. The merged list holds at most 60 items, taken round-robin: three
            full 50-item feeds offer 60 of their 150, then report that every item has aired
            until new ones appear.
          </li>
          <li>
            <code className="bs-code-inline">feedMaxAgeDays</code> (1–365, default no limit)
            skips items published longer ago than that. Search feeds need it: they mix in
            items months old. Undated items are kept.
          </li>
          <li>
            Every item the feed dates reaches the DJ with its day in the station&rsquo;s
            timezone, so it can tell news from history. A feed that gives a day and no clock
            keeps that day as written. This is on for every skill the generated tool serves,
            with no key to set; a skill with its own{' '}
            <code className="bs-code-inline">tool.mjs</code> passes on what its code returns.
          </li>
          <li>
            <code className="bs-code-inline">feed2</code> and{' '}
            <code className="bs-code-inline">feed3</code> add further feeds, merged
            round-robin with the first, and a headline in two of them is offered once. One
            that fails, takes more than six seconds or answers with something that isn&rsquo;t
            a feed is skipped while another answers, with a warning in the log naming it
            (once, until it recovers). If the feeds that
            answered have no items, the failure is the fetch error, naming every feed that
            failed by its key.
          </li>
          <li>
            Items are <strong>burned on read</strong>: at most six fresh ones reach a
            segment, and the next fire offers the ones after them rather than repeating.
          </li>
          <li>
            A fetch that fails or times out <strong>stands the segment down</strong> rather
            than letting the DJ invent one. So does a feed with nothing fresh left: a{' '}
            <strong>Run now</strong> or <code className="bs-code-inline">cron:</code> on a
            drained feed reports that it stood down.
          </li>
        </ul>
        <p className="text-muted">
          Only an <code className="bs-code-inline">http</code> or{' '}
          <code className="bs-code-inline">https</code> URL creates the tool — anything else
          is logged as a warning naming the skill, so a{' '}
          <code className="bs-code-inline">feed:</code> line never quietly does nothing. On a
          skill with its own <code className="bs-code-inline">tool.mjs</code>,{' '}
          <code className="bs-code-inline">feedMaxAgeDays</code>,{' '}
          <code className="bs-code-inline">feed2</code> and{' '}
          <code className="bs-code-inline">feed3</code> do nothing unless that code reads
          them, and the log says so. A station that still has News&rsquo;s old{' '}
          <code className="bs-code-inline">tool.mjs</code> gets none of these keys and no{' '}
          <code className="bs-code-inline">published</code> date until{' '}
          <strong>Reset to default</strong> removes it. A
          skill that ships its own <code className="bs-code-inline">tool.mjs</code> keeps it;
          the generated tool fills a gap, it never displaces a fetcher you wrote.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">CO-HOSTED DISCUSSIONS</p>
        <h2>One roster, one real voice per person.</h2>
        <p>
          Set <code className="bs-code-inline">cohosts: true</code>, or turn on{' '}
          <strong>Co-hosted discussion</strong> in the skill editor. The skill then uses the
          active scheduled show&apos;s host plus every guest co-host — the show roster is the
          authority, not a persona list stored in the skill. It produces exactly one
          contribution per person, in roster order, with 2–5 short sentences each.
        </p>
        <p>
          Speaker names do not belong in the spoken text. Each contribution carries the
          persona id separately, so it is rendered in that persona&apos;s own TTS voice and
          attributed to them in the booth and session memory. The whole exchange is
          rendered before the first line airs, then played back-to-back rather than mixed.
        </p>
        <p className="text-muted">
          On a solo or off-show hour the skill stands down; Run now reports that it requires
          a co-hosted show before any model or TTS call. If it has a data tool, that data
          must come back usable — gathered by the skill&apos;s own tool loop, or fetched in
          code when Segments &amp; Skills runs direct — or the whole discussion stays silent instead
          of inventing facts.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">A VOICE OF ITS OWN</p>
        <h2>The DJ&apos;s segment, in another voice.</h2>
        <p>
          A skill normally airs in the on-air DJ&apos;s voice. Turn on <strong>Voice</strong>{' '}
          in the skill editor, or set <code className="bs-code-inline">voiceEngine</code>{' '}
          with <code className="bs-code-inline">voiceId</code> (and{' '}
          <code className="bs-code-inline">voiceProvider</code> for cloud), and it always
          speaks in its own. The picker is the one personas use, with a sample button to
          audition before saving. Only the voice changes: the line is still the
          speaker&apos;s, at their own loudness and pace.
        </p>
        <p>
          The voice follows a persona&apos;s rules for its engine: a Kokoro id, a{' '}
          <code className="bs-code-inline">.wav</code> clone reference, a cloud voice id, or
          whatever your remote server understands. The editor refuses one that breaks
          them. A hand-edited file is read leniently: an unknown engine, or a blank
          ElevenLabs or Fish Audio voice, means no override, and any other voice the engine
          can&apos;t use is reset to that engine&apos;s default, as it would be for a persona.
        </p>
        <p className="text-muted">
          A co-hosted skill ignores its voice, since every contribution already speaks in
          its roster persona&apos;s own. If the engine is unavailable when the skill airs,
          the station&apos;s fallback or default voice reads it instead. A voice is not sent
          to the community catalog (clone references and server ids are station-local),
          but a zip export carries it.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">EDITING THE BUILT-INS</p>
        <h2>The shipped skills are files too.</h2>
        <p>
          The seven built-ins (weather, news, now-playing digs, curiosity, album anniversaries,
          library deep-cuts, and web search) ship as read-only templates under{' '}
          <code className="bs-code-inline">controller/src/skills/builtins/&lt;kind&gt;/</code>, and
          the first time the station boots both their{' '}
          <code className="bs-code-inline">SKILL.md</code> <em>and</em> their{' '}
          <code className="bs-code-inline">tool.mjs</code> are seeded into{' '}
          <code className="bs-code-inline">state/skills/&lt;kind&gt;/</code>.
          From then on they&rsquo;re ordinary editable skills: change the brief, cooldown,
          context, or label on the admin <strong>Skills</strong> page, and edit the{' '}
          <code className="bs-code-inline">tool.mjs</code> on disk + Rescan, exactly as you
          would for a skill you wrote. The seeder never overwrites a file that already exists,
          so your edits survive restarts and upgrades.
        </p>
        <p>
          A built-in still differs from a skill you add in three ways: it&rsquo;s enabled by
          default, it can be disabled but not deleted (delete its folder and the seeder
          restores it on the next boot), and its edit sheet has a{' '}
          <strong>↺ Reset to default</strong> that overwrites both files from the shipped
          template: the way back from a broken edit, and the way to pull in a newer
          image&rsquo;s <code className="bs-code-inline">tool.mjs</code>.
        </p>
        <p>
          The big one: <strong>News reads the BBC by default</strong>. Hit{' '}
          <strong>Edit</strong> on the News skill, paste your own feed URL and rewrite the
          brief in your station&rsquo;s voice, then Save. It&rsquo;s live on the next break,
          no restart. News is an ordinary feed skill — the same{' '}
          <code className="bs-code-inline">feed:</code> line any skill can carry.
        </p>
        <CodeBlock>{`---
name: news
label: News headlines
cooldown: 45m
feed: https://feeds.npr.org/1001/rss.xml   # RSS, Atom or RDF
feedMaxItems: 10
---
One fresh headline in a single sentence — in the station's voice,
not a newsreader's. Skip anything dull or stale; silence is fine.`}</CodeBlock>
        <p className="text-muted">
          The <code className="bs-code-inline">NEWS_FEED_URL</code> environment variable only
          seeds this file on the very first boot — after that the file (or the admin form)
          wins.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">tool.mjs — OPTIONAL</p>
        <h2>Let the DJ look before it speaks.</h2>
        <p>
          With a <code className="bs-code-inline">tool.mjs</code>, the DJ can fetch live data
          before deciding whether to air the line — the exact same mechanism the built-ins use
          (they&rsquo;re directories with a <code className="bs-code-inline">tool.mjs</code> too).
          Export a default function; return any JSON, and use{' '}
          <code className="bs-code-inline">{`{ available: false }`}</code> to tell the DJ
          there&rsquo;s nothing worth airing. The 3rd arg, <code className="bs-code-inline">services</code>,
          is the station facade (<code className="bs-code-inline">searchWeb</code>,{' '}
          <code className="bs-code-inline">library</code>, <code className="bs-code-inline">nowPlaying</code>,{' '}
          <code className="bs-code-inline">recentPlays</code>, <code className="bs-code-inline">onThisDay</code>,{' '}
          <code className="bs-code-inline">fetchHeadlines</code>,{' '}
          <code className="bs-code-inline">weatherOutlook</code>, <code className="bs-code-inline">weatherNews</code>, durable{' '}
          <code className="bs-code-inline">recall</code>), so a custom skill can reach as far as a built-in.
        </p>
        <CodeBlock>{`export default async function (ctx, state, services, config, input) {
  // ctx      — the moment: { time, weather, festival, dominantMood, clock }
  // state    — cross-tick memory (persists between firings)
  // services — the station facade (searchWeb, library, nowPlaying, onThisDay…)
  // config   — this skill's own SKILL.md frontmatter
  // input    — the agent's values for your declared inputs ({} if none)
  const artist = services.nowPlaying()?.artist;
  if (!artist) return { available: false };
  return { available: true, artist };
}

// OPTIONAL: gate the skill on a runtime condition (e.g. a search provider).
export const ready = (services) => services.searchReady();

// OPTIONAL: agent-steerable string params — the agent may pass a value or
// null for each; without this the tool is zero-arg (best for small models).
export const inputs = { query: 'what to search for; null for the default dig' };

// OPTIONAL: operator knobs — each one becomes a field in this skill's edit
// sheet. Values are saved to this skill's own SKILL.md and arrive as \`config\`.
export const configFields = {
  endpoint: { type: 'url',    label: 'Status API' },
  maxRows:  { type: 'number', label: 'Rows to read', min: 1, max: 50, integer: true },
};`}</CodeBlock>
        <div className="bs-callout">
          <div className="bs-eyebrow">A FEED NEEDS NO TOOL</div>
          <p>
            For an RSS/Atom feed you don&rsquo;t need any of this — a{' '}
            <code className="bs-code-inline">feed:</code> line does it (see{' '}
            <strong>Feeds without code</strong> above). Write a{' '}
            <code className="bs-code-inline">tool.mjs</code> when the skill needs something a
            feed can&rsquo;t give it: an authenticated API, the music library, the play log.
          </p>
        </div>
        <p>
          The call is timeout-guarded and any error degrades cleanly to &ldquo;no
          data&rdquo;; a slow or broken skill can never hang the station. With neither a{' '}
          <code className="bs-code-inline">tool.mjs</code> nor a{' '}
          <code className="bs-code-inline">feed:</code>, the skill writes from its brief
          alone — no live data to look at.
        </p>
        <p>
          <code className="bs-code-inline">configFields</code> is how a skill gets its own
          settings without anyone touching the controller: <code className="bs-code-inline">text</code>,{' '}
          <code className="bs-code-inline">url</code> or <code className="bs-code-inline">number</code>, up to
          eight of them. Because they&rsquo;re declared in the code rather than keyed to the
          skill&rsquo;s name, a <em>copy</em> of a skill keeps its settings: that&rsquo;s what
          makes a second news source, on a second feed, a matter of export → rename →
          import.
        </p>
        <div className="bs-callout">
          <div className="bs-eyebrow">IT RUNS YOUR CODE</div>
          <p>
            <code className="bs-code-inline">tool.mjs</code> executes inside the controller,
            the same trust model as installing a local tool. Only drop in code you&rsquo;ve
            read and trust.
          </p>
        </div>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">SHARING</p>
        <h2>Send one out, pull one in.</h2>
        <p>
          Wrote a skill worth passing on? On the admin <strong>Skills</strong> page, any
          prompt-only skill (no <code className="bs-code-inline">tool.mjs</code>) grows a{' '}
          <strong>Share to community</strong> button. It opens a prefilled GitHub issue; a
          workflow checks the slug and frontmatter and opens a one-file PR. Once that&rsquo;s
          merged the skill ships in the next controller image, so any station can pick it up —
          with your GitHub handle and the dates stamped on it (the Community list shows
          &ldquo;by @who · added · updated&rdquo; under each entry).
        </p>
        <p>
          The other direction is the <strong>Community</strong> button next to{' '}
          <strong>New skill</strong>. It lists the shipped catalog; <strong>Install</strong>{' '}
          drops a copy into <code className="bs-code-inline">state/skills/</code> — toggled
          off, for you to read before it airs. The catalog is prompt-only by design, so
          installing from it never runs anyone else&rsquo;s code.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">ZIP EXPORT / IMPORT</p>
        <h2>Hand a skill straight to another operator.</h2>
        <p>
          To pass a skill directly instead, the edit sheet has an{' '}
          <strong>↓ Export</strong> that streams a <code className="bs-code-inline">.zip</code>{' '}
          (the <code className="bs-code-inline">SKILL.md</code>, plus{' '}
          <code className="bs-code-inline">tool.mjs</code> if it has one). The Community modal
          has the matching <strong>Import .zip</strong>. Like everything else, an import lands
          disabled.
        </p>
        <div className="bs-callout">
          <div className="bs-eyebrow">A ZIP CAN CARRY CODE</div>
          <p>
            Unlike the reviewed catalog, an imported{' '}
            <code className="bs-code-inline">.zip</code> may include a{' '}
            <code className="bs-code-inline">tool.mjs</code>. It is held unloaded — none of
            it runs — and the skill shows <strong>code to review</strong>. Open it with{' '}
            <strong>Edit</strong>, read the source, then <strong>trust and load</strong> it
            or <strong>discard</strong> it. A restored backup&rsquo;s skill code is held the
            same way unless it is already live on this station.
          </p>
        </div>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">GOING LIVE</p>
        <h2>Discovered, then enabled by you.</h2>
        <p>
          A freshly dropped skill appears on the admin <strong>Skills</strong> page toggled{' '}
          <strong>off</strong>. It can&rsquo;t air (by itself or via the DJ) until you
          enable it there. Dropping a folder never puts unreviewed content on air, but a{' '}
          <code className="bs-code-inline">tool.mjs</code> you place by hand is loaded on
          every scan, enabled or not — so only drop in code you&rsquo;ve read.
        </p>
        <p>
          Skills load at boot, and on demand via the <strong>Rescan state/skills</strong>{' '}
          button on that page, which picks up new folders and edits to{' '}
          <code className="bs-code-inline">SKILL.md</code> /{' '}
          <code className="bs-code-inline">tool.mjs</code> without a restart. Like the
          built-ins, a custom skill only fires autonomously when it&rsquo;s enabled{' '}
          <em>and</em> assigned to the persona on air (Personas page). <strong>Run now</strong>{' '}
          is an operator override that ignores the toggle, the persona, the frequency gate,
          and the cooldown. A co-hosted skill still requires an active host-and-guest show roster.
        </p>
        <p>
          A <code className="bs-code-inline">cron:</code> timer sits between the two. It
          ignores the frequency gate and the cooldown the way <strong>Run now</strong> does,
          but it is not an operator pressing a button, so it still stands down when the
          skill is off, when the on-air DJ doesn&rsquo;t run it, when the station voice is
          off, mid-programme, with nobody listening, or once the daily token budget is
          spent. Each stand-down says which of those it was in the booth log.
        </p>
        <p className="text-muted">
          Worth knowing before you add one: a cron <em>always speaks</em>. The ordinary
          between-track tick lets the DJ decide there&rsquo;s nothing worth saying, and it
          often does. A cron takes the forced path instead, where staying silent isn&rsquo;t
          on offer. Good for a fixed daily moment; poor for a skill written to speak only
          when something is notable.
        </p>
        <p className="text-muted">
          Full reference, including the example skill, lives in{' '}
          <code className="bs-code-inline">docs/custom-skills.md</code>.
        </p>
      </section>
    </ManualPage>
  );
}
