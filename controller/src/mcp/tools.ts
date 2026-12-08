/**
 * The SUB/WAVE MCP tool set — the single source of truth for both transports
 * (the controller's HTTP mount in routes/mcp.ts, and the standalone stdio
 * server in mcp-subwave/src/index.ts). `registerSubwaveTools(server, client)`
 * registers all 20 tools on an McpServer; each tool is a thin wrapper over one
 * controller endpoint via the shared SubwaveClient.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SubwaveError, type RequestStatus, type SubwaveClient } from "./client.js";
// Zod-only module, so it resolves in the standalone stdio server's build too.
import { REQUEST_NAME_MAX, REQUEST_TEXT_MAX } from "../schemas/request.js";
import { DJ_SEGMENT_TYPES, skipBodyShape } from "../schemas/dj.js";

/** Render any value as a text content block. */
function text(value: unknown): { type: "text"; text: string } {
  return {
    type: "text",
    text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wrap a tool body so SubwaveError (and anything else) becomes an MCP error
 * result the agent can read, rather than a thrown exception. The error text is
 * already actionable — see client.ts — so we pass it straight through.
 */
async function run(
  body: () => Promise<{ content: ReturnType<typeof text>[]; structuredContent?: Record<string, unknown> }>,
) {
  try {
    return await body();
  } catch (err) {
    const message =
      err instanceof SubwaveError
        ? err.message
        : `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
    return { content: [text(message)], isError: true };
  }
}

// Song requests resolve in the booth in the background (LLM match + TTS
// intro); the receipt is polled until it lands. The default budget covers a
// slow homelab LLM leg; past it the tool hands back the id for a later status
// call. The HTTP transport passes a shorter budget (see routes/mcp.ts) so an
// unauthenticated POST can't hold a connection open for the full 45s.
const REQUEST_POLL_MS = 2_000;
const DEFAULT_REQUEST_POLL_BUDGET_MS = 45_000;

export interface RegisterToolsOptions {
  /** Max time subwave_request_song blocks polling for an outcome. */
  requestPollBudgetMs?: number;
}

/**
 * Wraps every tool's output shape. The SDK publishes a zod output schema with
 * `$schema: draft-07` (its zod v4 path hard-codes that target), and an MCP
 * client that validates structured output with a JSON Schema 2020-12-only
 * validator refuses the whole tool over that one line ("unsupported
 * dialect"). Clearing it through zod metadata publishes the schema with no
 * dialect, so each client reads it in its own default, draft-07 or 2020-12.
 * Declaring 2020-12 instead would break the draft-07 clients the same way.
 * That is safe only while these shapes use nothing the two dialects read
 * differently (tuples, `definitions`/`$defs`, `dependencies`);
 * `scripts/mcp-output-schema.test.ts` pins both halves.
 */
function output<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).meta({ $schema: undefined });
}

/** Shared output shape for the request tools — mirrors GET /request/:id. */
const REQUEST_OUTPUT = {
  requestId: z.string(),
  status: z.string().describe("'pending' | 'resolved' | 'failed' | 'unknown'"),
  success: z.boolean().optional(),
  ack: z.string().nullable().optional(),
  track: z.object({ title: z.string(), artist: z.string().nullable() }).nullable().optional(),
  queuePosition: z.number().nullable().optional(),
  message: z.string().nullable().optional(),
};

function summarizeRequest(requestId: string, status: RequestStatus): string {
  if (status.status === "resolved") {
    return (
      `Queued "${status.track?.title}" by ${status.track?.artist} at position ` +
      `${status.queuePosition}. DJ says: ${status.ack ?? "(no ack)"}`
    );
  }
  if (status.status === "failed") {
    return `Request not fulfilled: ${status.message ?? "no match in the library."}`;
  }
  if (status.status === "pending") {
    return (
      `Request ${requestId} is still being matched in the booth — check the outcome ` +
      `with subwave_request_status in a little while.`
    );
  }
  return `Request ${requestId} is unknown to the controller — it was pruned or lost to a restart.`;
}

/** Register the full SUB/WAVE tool set on an McpServer. */
export function registerSubwaveTools(
  server: McpServer,
  client: SubwaveClient,
  options: RegisterToolsOptions = {},
): void {
  const pollBudgetMs = options.requestPollBudgetMs ?? DEFAULT_REQUEST_POLL_BUDGET_MS;
  const pollBudgetLabel = `~${Math.round(pollBudgetMs / 1000)}s`;
  // -------------------------------------------------------------------------
  // subwave_health — is the station up?
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_health",
    {
      title: "SUB/WAVE liveness",
      description:
        "Check that the SUB/WAVE controller is reachable and the station reports on-air. " +
        "Call this first when other tools fail — it separates 'stack is down' from " +
        "'endpoint-specific problem'.",
      inputSchema: {},
      outputSchema: output({ onAir: z.boolean() }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const onAir = await client.health();
        return {
          content: [text(onAir ? "SUB/WAVE is on-air." : "Controller reachable, but not reporting on-air.")],
          structuredContent: { onAir },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_now_playing — what's on-air right now
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_now_playing",
    {
      title: "Now playing on SUB/WAVE",
      description:
        "Get the track currently on-air on the SUB/WAVE radio station, plus station " +
        "context (time, weather, dominant mood) and live listener counts. Call this " +
        "before requesting a song or sending a DJ update so the request fits what's " +
        "actually playing (e.g. \"something slower than this\").",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.nowPlaying();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_station_state — queue, history, booth log
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_station_state",
    {
      title: "SUB/WAVE queue & history",
      description:
        "Get the SUB/WAVE station state: the upcoming track queue, recently played " +
        "history, and — when this connection has admin credentials — the DJ booth log. " +
        "Use this to check whether a requested song already landed in the queue, or to " +
        "review what the DJ has been doing.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.state();
        // The booth log is operator diagnostics, off the public /state read.
        const djLog = await client.boothLog();
        return { content: [text(djLog ? { ...data, djLog } : data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_schedule — shows, personas, weekly grid
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_schedule",
    {
      title: "SUB/WAVE schedule",
      description:
        "Get the station's programming: DJ personas, shows, and the weekly schedule " +
        "grid (interpreted in the station's timezone, which is included). Useful for " +
        "knowing who's on air and whether a guest show or programme is running before " +
        "firing 'banter' or 'programme-*' segments.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.schedule();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_session — the DJ's live session transcript
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_session",
    {
      title: "SUB/WAVE DJ session",
      description:
        "Get the DJ's current stream session — its identity (show or auto period/mood, " +
        "start time) and the recent transcript of spoken segments and events. This is " +
        "what the DJ 'remembers'; read it to keep an announcement coherent with what " +
        "was just said on-air.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.session();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_request_song — ask the AI DJ to play something
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_request_song",
    {
      title: "Request a song",
      description:
        "Submit a natural-language song request to the SUB/WAVE AI DJ. Accepts a " +
        "specific track or artist (\"play Midnight City by M83\"), a vibe (\"something " +
        "calm for a rainy evening\"), or a follow-on like \"more like this\". The DJ " +
        "matches it against the library, writes a spoken intro, and queues the track — " +
        "it does NOT interrupt the current song. The controller resolves requests in " +
        `the background; this tool waits (up to ${pollBudgetLabel}) for the outcome and reports it ` +
        "(if still pending after that, poll subwave_request_status with the returned id). " +
        "Public endpoint, rate-limited to 1 request per 20s and 8 per hour; requests " +
        "pause when nobody is listening. For an exact, non-LLM pick use " +
        "subwave_search_library + subwave_queue_track instead.",
      inputSchema: {
        // Caps come from the shared request schema, not hand-copied figures:
        // an MCP client refused at a stale 280 would never reach the route that
        // now accepts more. src/mcp/ is controller-side, so it imports the
        // schema module directly.
        request: z
          .string()
          .min(1)
          .max(REQUEST_TEXT_MAX)
          .describe(
            "What to play, in plain language. A song, an artist, a mood, or " +
              `'more like this'. Max ${REQUEST_TEXT_MAX} chars.`,
          ),
        requester: z
          .string()
          .max(REQUEST_NAME_MAX)
          .optional()
          .describe("Name to credit the request to on-air. Defaults to 'anon'."),
      },
      outputSchema: output(REQUEST_OUTPUT),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ request, requester }) =>
      run(async () => {
        const receipt = await client.requestSong(request, requester);
        let status: RequestStatus = { status: receipt.status || "pending" };
        const deadline = Date.now() + pollBudgetMs;
        while (status.status === "pending" && Date.now() < deadline) {
          await sleep(REQUEST_POLL_MS);
          status = await client.requestStatus(receipt.requestId);
        }
        return {
          content: [text(summarizeRequest(receipt.requestId, status))],
          structuredContent: { requestId: receipt.requestId, ...status },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_request_status — poll an earlier request's outcome
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_request_status",
    {
      title: "Check a song request",
      description:
        "Look up the outcome of a previously submitted song request by its requestId " +
        "(returned by subwave_request_song). Status 'unknown' means the id was pruned " +
        "or lost to a controller restart — stop polling.",
      inputSchema: {
        requestId: z.string().min(1).describe("The requestId from subwave_request_song."),
      },
      outputSchema: output(REQUEST_OUTPUT),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ requestId }) =>
      run(async () => {
        const status = await client.requestStatus(requestId);
        return {
          content: [text(summarizeRequest(requestId, status))],
          structuredContent: { requestId, ...status },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_search_library — deterministic library search (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_search_library",
    {
      title: "Search the music library",
      description:
        "Search the station's music library by title/artist/album terms. Returns up to " +
        "12 queue-ready tracks (id, title, artist, album, year, genre, duration, mood " +
        "tags). ADMIN endpoint — no LLM, no rate limit. Pair with subwave_queue_track " +
        "to queue an exact result.",
      inputSchema: {
        q: z.string().min(1).describe("Search terms, e.g. 'boards of canada roygbiv'."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ q }) =>
      run(async () => {
        const data = await client.searchLibrary(q);
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_similar_tracks — CLAP "sounds like this" neighbours (station gate)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_similar_tracks",
    {
      title: "Tracks that sound like this one",
      description:
        "Find tracks whose ACTUAL SOUND (timbre, instrumentation, production, energy) is " +
        "closest to a seed track — blind to tags and metadata, so it works for " +
        "instrumentals and non-English tracks. Pass a track id (best; take it from " +
        "subwave_now_playing or subwave_search_library) OR free text to resolve as a " +
        "title/artist. Needs no admin credentials: it is gated by the STATION password " +
        "and open on a public station. Never errors on a library without audio " +
        "fingerprints — it returns an empty list plus a `reason` saying why " +
        "('no-audio-index' = the station has no CLAP analysis at all, " +
        "'seed-not-analysed' = this track specifically, 'seed-not-found' = nothing " +
        "matched). Reading is all it does; pair it with subwave_queue_track (admin) or " +
        "subwave_request_song to actually put one on air.",
      inputSchema: {
        id: z.string().min(1).optional().describe("Track id to seed from — preferred over q."),
        q: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Free text resolved to a seed track, e.g. 'boards of canada roygbiv'. Used when id is " +
              "absent, or when the id's track has no audio fingerprint of its own.",
          ),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 12, cap 50)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ id, q, limit }) =>
      run(async () => {
        if (!id && !q) {
          return { content: [text("Pass either `id` (a track id) or `q` (text to resolve to one).")], isError: true };
        }
        const data = await client.similarTracks({ id, q, limit });
        // The reason is the whole point of an empty result here — surface it as
        // prose so a model reading only the text block still learns whether to
        // try a different seed or stop asking this station for sound matches.
        if (!data.results?.length) {
          return { content: [text(`No sound-alike tracks: ${data.reason}${data.message ? ` — ${data.message}` : ""}`)] };
        }
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_queue_track — queue an exact track (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_queue_track",
    {
      title: "Queue an exact track",
      description:
        "Push a specific track onto the play queue — an operator pick, no DJ intro, no " +
        "rate limit. ADMIN endpoint. Pass the fields of a subwave_search_library " +
        "result; id and title are required. The track plays after the queue ahead of " +
        "it; it does not interrupt the current song.",
      inputSchema: {
        id: z.string().min(1).describe("Track id from subwave_search_library."),
        title: z.string().min(1),
        artist: z.string().optional(),
        album: z.string().optional(),
        year: z.number().optional(),
        genre: z.string().optional(),
      },
      outputSchema: output({
        ok: z.boolean(),
        track: z.object({ title: z.string(), artist: z.string().nullable() }),
        queuePosition: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (track) =>
      run(async () => {
        const result = await client.queueTrack(track);
        return {
          content: [
            text(
              `Queued "${result.track.title}"${result.track.artist ? ` by ${result.track.artist}` : ""} ` +
                `at position ${result.queuePosition}.`,
            ),
          ],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_queue_block — queue a whole album / artist block (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_queue_block",
    {
      title: "Queue an album or artist block",
      description:
        "Queue a whole album, or a run of tracks by one artist, in ONE action — the " +
        "operator gesture behind an album show. ADMIN endpoint. Name the block with a " +
        "trackId from any subwave_search_library result (the server resolves the " +
        "album/artist off it), a pre-resolved album/artist id, or an artist name. " +
        "An album is queued in its own disc/track order and can be neither shuffled " +
        "nor limited — that ordering is the whole point of a block. Capped at 30 " +
        "tracks; a longer record is truncated and says so. The never-play blocklist " +
        "is NOT bypassed: blocked tracks are skipped and named in `skipped`, and the " +
        "rest queue. `runsPastShowChange` warns when the block outlasts the current " +
        "show — nothing is cut, it is the operator's call.",
      inputSchema: {
        kind: z.enum(["album", "artist"]).describe("What the block is a block of."),
        trackId: z.string().optional().describe("Any track from the album, or by the artist."),
        id: z.string().optional().describe("A pre-resolved album or artist id."),
        artist: z.string().optional().describe("Artist by name. Artist blocks only."),
        limit: z.number().int().optional().describe("Artist blocks only; default 10, max 30."),
        order: z.enum(["natural", "shuffle"]).optional().describe("Albums are refused 'shuffle'."),
      },
      outputSchema: output({
        ok: z.boolean(),
        kind: z.enum(["album", "artist"]),
        blockId: z.string(),
        label: z.string(),
        queued: z.number(),
        queuePosition: z.number().nullable(),
        truncated: z.number(),
        skipped: z.array(
          z.object({
            title: z.string().nullable(),
            artist: z.string().nullable(),
            reason: z.string(),
            blockedBy: z.unknown().nullable(),
          }),
        ),
        runsPastShowChange: z
          .object({ at: z.string(), show: z.string().nullable(), bySec: z.number() })
          .nullable(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (body) =>
      run(async () => {
        const result = await client.queueBlock(body as Record<string, unknown>);
        // Every caveat is stated in the text, not only in the structured
        // payload: a model that queues an album and is not told two tracks were
        // never-played will report a complete record on air.
        const notes = [
          result.skipped.length ? `${result.skipped.length} skipped (never-play blocklist)` : null,
          result.truncated ? `${result.truncated} over the 30-track limit` : null,
          result.runsPastShowChange
            ? `runs ~${Math.round(result.runsPastShowChange.bySec / 60)}min past the next show change`
            : null,
        ].filter(Boolean);
        return {
          content: [
            text(
              `Queued ${result.queued} track${result.queued === 1 ? "" : "s"} from "${result.label}"` +
                (notes.length ? ` — ${notes.join("; ")}.` : "."),
            ),
          ],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_skip_track — force-end the current track (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_skip_track",
    {
      title: "Skip the current track",
      description:
        "Force-end the track playing right now and move to the next item — an operator " +
        "override, since every listener hears the same broadcast. ADMIN endpoint. Use " +
        "sparingly and deliberately; there is intentionally no listener-facing skip. " +
        "Pass `expectId` to skip only a specific track: if it has already ended, or a " +
        "jingle, bed or pause-and-talk break is on air instead, nothing is skipped.",
      inputSchema: {
        expectId: skipBodyShape.expectId.describe(
          "Optional. The subsonic_id of the track you mean to skip, from subwave_now_playing. " +
            "Omit it to end whatever is on air.",
        ),
      },
      // Every field POST /dj/skip answers with. A client validates structured
      // content against this with no additional properties allowed, so an
      // undeclared `pending`/`committed` turned every skip — and every
      // refusal — into a thrown -32602 after the skip had already run.
      outputSchema: output({
        ok: z.boolean(),
        pending: z.boolean().optional(),
        committed: z.boolean().optional(),
        reason: z.string().optional(),
        error: z.string().optional(),
        onAirId: z.string().nullable().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ expectId }) =>
      run(async () => {
        const result = await client.skipTrack(expectId);
        if (!result.ok) {
          return {
            content: [text(`Skip refused (${result.reason}): ${result.error ?? "nothing skipped"}.`)],
            structuredContent: { ...result },
          };
        }
        return { content: [text("Track skipped — the next queue item is taking over.")], structuredContent: { ...result } };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_dj_announce — put a spoken update on-air (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_dj_announce",
    {
      title: "Send a DJ announcement",
      description:
        "Make the SUB/WAVE DJ speak an update on-air — a news flash, a weather warning, " +
        "a shout-out, anything you want voiced. ADMIN endpoint: needs admin credentials " +
        "on this MCP connection.\n" +
        "mode='styled' (default) treats your text as an instruction and lets the DJ " +
        "rewrite it in persona before speaking — best when you give a topic or rough " +
        "wording. mode='raw' speaks your text verbatim — best for exact wording (use " +
        "raw for emergency alerts so nothing gets paraphrased).\n" +
        "placement='solo' (default) is a heavy-ducked solo DJ moment; placement=" +
        "'over-track' is lightly ducked so the DJ talks over the playing song.\n" +
        "sfx names a sound effect from the station library to air under the opening " +
        "words as an attention stinger (e.g. 'airhorn' before an emergency warning) — " +
        "list valid names with subwave_list_sfx.",
      inputSchema: {
        message: z
          .string()
          .min(1)
          .max(500)
          .describe("The update to put on-air — finished words, or a topic to voice. Max 500 chars."),
        mode: z
          .enum(["styled", "raw"])
          .default("styled")
          .describe("'styled': DJ rewrites it in persona. 'raw': spoken verbatim."),
        placement: z
          .enum(["solo", "over-track"])
          .default("solo")
          .describe("'solo': ducked solo moment. 'over-track': voiced over the current song."),
        sfx: z
          .string()
          .optional()
          .describe(
            "Optional sound-effect name to air under the announcement's opening words " +
              "(defaults available on most stations: airhorn, record-scratch, applause, " +
              "whoosh, drum-roll). Omit for voice only.",
          ),
        before: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional: a queued track's qid (from subwave_queue's upcoming rows). The words are " +
              "written and voiced now and wait in the queue, airing at the change into that track. " +
              "Omit to air now.",
          ),
      },
      outputSchema: output({
        ok: z.boolean(),
        mode: z.enum(["raw", "styled"]),
        kind: z.string(),
        spoken: z.string(),
        sfx: z.string().nullable().optional(),
        placed: z.object({ id: z.string(), before: z.string(), durationSec: z.number() }).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ message, mode, placement, sfx, before }) =>
      run(async () => {
        const kind = placement === "over-track" ? "link" : "dj-speak";
        const result = await client.djSay(message, mode, kind, sfx, before);
        const stinger = result.sfx ? ` with '${result.sfx}' stinger` : "";
        const when = result.placed ? `Placed before queued row ${result.placed.before}` : "On-air now";
        return {
          content: [text(`${when} (${result.mode}/${result.kind}${stinger}): "${result.spoken}"`)],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_dj_segment — fire a scripted voice segment (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_dj_segment",
    {
      title: "Fire a DJ voice segment",
      description:
        "Trigger one of the SUB/WAVE DJ's scripted voice segments on demand: " +
        "'station-id' (station ident), 'hourly' (time/weather check-in), 'link' (a " +
        "between-track auto-DJ link), 'banter' (multi-voice guest exchange — needs a " +
        "guest show on air), or 'programme-intro'/'programme-feature'/'programme-outro' " +
        "(episode beats — need a programme show on air; check subwave_schedule first). " +
        "ADMIN endpoint. This is an operator override: it bypasses the DJ's frequency " +
        "gate. For a custom message, use subwave_dj_announce; for a data-driven " +
        "segment (weather, news, …), use subwave_run_skill.",
      inputSchema: {
        type: z
          .enum(DJ_SEGMENT_TYPES)
          .describe("Which scripted segment to fire. With `before`, only 'station-id' and 'programme-feature'."),
        before: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional: a queued track's qid (from subwave_queue's upcoming rows). The words are " +
              "written and voiced now and wait in the queue, airing at the change into that track. " +
              "Omit to air now.",
          ),
      },
      outputSchema: output({
        ok: z.boolean(),
        type: z.string(),
        spoken: z.string(),
        placed: z.object({ id: z.string(), before: z.string(), durationSec: z.number() }).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ type, before }) =>
      run(async () => {
        const result = await client.djSegment(type, before);
        return {
          content: [text(result.placed
            ? `Placed '${result.type}' segment before queued row ${result.placed.before}: "${result.spoken}"`
            : `Fired '${result.type}' segment. On-air: "${result.spoken}"`)],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_list_skills — the skill catalogue (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_list_skills",
    {
      title: "List DJ skills",
      description:
        "List the DJ's between-track segment skills — the built-ins (weather, news, " +
        "traffic, curiosity, album-anniversary, library-deep-cut, web-search) plus any " +
        "operator-authored skills — with their labels, cooldowns, and enabled state. " +
        "ADMIN endpoint. Use the 'name' field with subwave_run_skill.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.listSkills();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_run_skill — run a named skill segment now (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_run_skill",
    {
      title: "Run a DJ skill",
      description:
        "Run one of the DJ's segment skills on-air right now — e.g. 'weather' for a " +
        "weather check-in, 'news' for a headlines beat, or any custom skill the " +
        "operator has installed. The segment director fetches real data and voices it " +
        "in persona. ADMIN endpoint; operator override (ignores cooldowns and the " +
        "frequency gate, works even on a disabled skill). List valid names with " +
        "subwave_list_skills.",
      inputSchema: {
        name: z.string().min(1).describe("Skill name from subwave_list_skills, e.g. 'weather'."),
        before: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional: a queued track's qid (from subwave_queue's upcoming rows). The words are " +
              "written and voiced now and wait in the queue, airing at the change into that track. " +
              "Omit to air now.",
          ),
      },
      outputSchema: output({
        ok: z.boolean(),
        name: z.string(),
        spoken: z.string().nullable(),
        placed: z.object({ id: z.string(), before: z.string(), durationSec: z.number() }).nullable().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ name, before }) =>
      run(async () => {
        const result = await client.runSkill(name, before);
        return {
          content: [
            text(
              result.placed
                ? `Placed skill '${result.name}' before queued row ${result.placed.before}: "${result.spoken}"`
                : result.spoken
                ? `Ran skill '${result.name}'. On-air: "${result.spoken}"`
                : `Ran skill '${result.name}' — it chose to stay silent this time.`,
            ),
          ],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_list_sfx — the sound-effects library (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_list_sfx",
    {
      title: "List sound effects",
      description:
        "List the station's sound-effects library — short stingers (≤10s) the DJ can " +
        "play under a voice line or on their own. ADMIN endpoint. Use a returned name " +
        "with subwave_play_sfx or the sfx parameter of subwave_dj_announce.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.listSfx();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_play_sfx — fire a sound effect on-air (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_play_sfx",
    {
      title: "Play a sound effect on-air",
      description:
        "Fire a sound effect from the station library on-air immediately — mixed over " +
        "the programme with a light music duck (it does not stop the song). ADMIN " +
        "endpoint. Good as a standalone attention cue; to pair a stinger with spoken " +
        "words, prefer subwave_dj_announce's sfx parameter so the two are aligned. " +
        "List valid names with subwave_list_sfx.",
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe("Effect name, e.g. 'airhorn'. List valid names with subwave_list_sfx."),
      },
      outputSchema: output({ ok: z.boolean(), name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ name }) =>
      run(async () => {
        const result = await client.playSfx(name);
        return {
          content: [text(`Sound effect '${result.name}' is going to air.`)],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_list_jingles — the jingle library (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_list_jingles",
    {
      title: "List jingles",
      description:
        "List the station's jingle library — full-level clips (idents, event " +
        "announcements) that play as their own item in the programme rather than " +
        "under it. Unlike sound effects these have no length cap. ADMIN endpoint. " +
        "Use a returned filename with subwave_play_jingle.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const data = await client.listJingles();
        return { content: [text(data)] };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_play_jingle — air a jingle at the next safe boundary (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_play_jingle",
    {
      title: "Air a jingle",
      description:
        "Queue a jingle from the station library to air at the next safe track boundary — " +
        "at full level, with the programme yielding to it. ADMIN endpoint. This is the " +
        "tool for anything longer than a stinger (an event announcement, a sponsor " +
        "spot, a station ident): subwave_play_sfx mixes UNDER the music and is capped " +
        "at 10 seconds. It is queued, not instant — the station never cuts a song off " +
        "mid-play, and active speech or a bed/track pair defers it. DO NOT retry a call that " +
        "succeeded: the queue behind this has no cancel, so a second push airs the " +
        "announcement twice. Calling again before the first has aired is refused with " +
        "\"already queued\" — that means your press landed. List valid filenames with " +
        "subwave_list_jingles.",
      inputSchema: {
        filename: z
          .string()
          .min(1)
          .describe("Jingle filename, e.g. 'jingle_a1b2c3d4.wav'. List valid ones with subwave_list_jingles."),
      },
      outputSchema: output({ ok: z.boolean(), filename: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ filename }) =>
      run(async () => {
        const result = await client.playJingle(filename);
        return {
          content: [text(`Jingle '${result.filename}' is queued for the next safe boundary.`)],
          structuredContent: { ...result },
        };
      }),
  );

  // -------------------------------------------------------------------------
  // subwave_refresh_playlist — rebuild the fallback auto-playlist (admin)
  // -------------------------------------------------------------------------
  server.registerTool(
    "subwave_refresh_playlist",
    {
      title: "Refresh the auto-playlist",
      description:
        "Rebuild the Liquidsoap fallback auto-playlist for the current mood right now, " +
        "instead of waiting for the scheduled refresh. ADMIN endpoint. Use after big " +
        "library changes or a mood shift; it does not affect the current track or the " +
        "request queue.",
      inputSchema: {},
      outputSchema: output({ ok: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    () =>
      run(async () => {
        const result = await client.refreshPlaylist();
        return { content: [text("Auto-playlist rebuilt for the current mood.")], structuredContent: { ...result } };
      }),
  );
}
