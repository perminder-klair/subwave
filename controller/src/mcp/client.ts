/**
 * HTTP client for the SUB/WAVE controller API — the shared implementation
 * behind both MCP transports:
 *   - the controller's built-in HTTP MCP endpoint (routes/mcp.ts), which points
 *     this client at the controller's own port (loopback) and forwards the
 *     caller's Authorization header, and
 *   - the standalone stdio server (mcp-subwave/src/index.ts), which points it at
 *     SUBWAVE_API_URL with admin creds from its own environment.
 *
 * Four endpoint classes matter here:
 *   - public, read-only:        GET /health, /now-playing, /state, /schedule,
 *                               /session, /request/:id
 *   - public, rate-limited:     POST /request (202 receipt + background resolve)
 *   - station-password gated:   GET /similar-tracks — open on a public station,
 *                               closed on a private one (a DIFFERENT secret
 *                               from the admin one; see stationHeader)
 *   - admin, Basic-auth gated:  the /dj/* command surface, /sfx and
 *                               /debug/dj-log (the booth log)
 *
 * Every failure is turned into a SubwaveError carrying a message written for
 * the agent — it says what went wrong AND what to do about it, so the model
 * can recover (wait out a cooldown, supply credentials) instead of guessing.
 */

import { fetchWithTimeout } from "../util/fetch-timeout.js";

/** A failure the agent should be able to read and act on directly. */
export class SubwaveError extends Error {
  /** Optional seconds-to-wait, surfaced from HTTP 429 Retry-After. */
  readonly retryAfter?: number;
  constructor(message: string, retryAfter?: number) {
    super(message);
    this.name = "SubwaveError";
    this.retryAfter = retryAfter;
  }
}

export interface SubwaveConfig {
  /** Controller base URL, no trailing slash. */
  baseUrl: string;
  /** Admin Basic-auth user — only needed for the DJ control endpoints. */
  adminUser?: string;
  /** Admin Basic-auth password — only needed for the DJ control endpoints. */
  adminPass?: string;
  /**
   * Pre-formed Authorization header to forward verbatim on admin calls, used
   * by the controller's HTTP MCP mount to pass the caller's credentials
   * straight through. Takes precedence over adminUser/adminPass when set.
   */
  forwardAuth?: string;
  /**
   * Original caller IP to forward as X-Forwarded-For, used by the controller's
   * HTTP MCP mount so per-IP rate limiting (POST /request) keys on the real
   * caller instead of collapsing every MCP user into the loopback address.
   */
  forwardIp?: string;
  /**
   * The STATION password (settings.privacy.password) — a different credential
   * from the admin one, gating the listener-facing reads (GET /similar-tracks).
   * Unset is the normal case: a public station has no locks and the gate is
   * open. From the stdio server this is SUBWAVE_STATION_PASSWORD.
   */
  stationPassword?: string;
  /**
   * Pre-formed x-station-auth value to forward verbatim, used by the
   * controller's HTTP MCP mount to pass the caller's station password through
   * exactly as the Authorization header is. Takes precedence over
   * stationPassword when set.
   */
  forwardStationAuth?: string;
}

/** POST /request hands back a receipt; the booth resolves in the background. */
export interface RequestSubmission {
  success: boolean;
  requestId: string;
  status: string;
}

/** GET /request/:id — outcome of a submitted request. */
export interface RequestStatus {
  /** 'pending' | 'resolved' | 'failed' | 'unknown' (pruned or lost to a restart). */
  status: string;
  success?: boolean;
  /** DJ's spoken acknowledgement of the request, when matched. */
  ack?: string | null;
  track?: { title: string; artist: string | null } | null;
  /** 1-based position in the upcoming queue. */
  queuePosition?: number | null;
  /** Operator-facing message on a miss / closed / throttled request. */
  message?: string | null;
}

export interface DjSayResult {
  ok: boolean;
  mode: "raw" | "styled";
  kind: "dj-speak" | "link";
  /** The exact words sent to air (post-LLM rewrite when mode=styled). */
  spoken: string;
  /** Sound effect aired under the announcement, when one was requested. */
  sfx?: string | null;
  /** With `before`: where the line waits (it airs at the change into it). */
  placed?: PlacedPress;
}

/** A press placed before a queued track (`before`, placed-line.ts). */
export interface PlacedPress {
  id: string;
  before: string;
  durationSec: number;
}

export interface DjSegmentResult {
  ok: boolean;
  type: string;
  spoken: string;
  placed?: PlacedPress;
}

export interface DjSkillResult {
  ok: boolean;
  name: string;
  /** What went to air — null when the skill chose to stay silent. */
  spoken: string | null;
  /** With `before`: where the line waits, or null when nothing was written. */
  placed?: PlacedPress | null;
}

export interface QueueTrackResult {
  ok: boolean;
  track: { title: string; artist: string | null };
  queuePosition: number;
}

/** POST /dj/queue-block — a whole album or artist block queued in one action. */
export interface QueueBlockResult {
  ok: boolean;
  kind: 'album' | 'artist';
  blockId: string;
  label: string;
  queued: number;
  queuePosition: number | null;
  truncated: number;
  /** Tracks the never-play blocklist refused — the block is NOT exempt from it. */
  skipped: { title: string | null; artist: string | null; reason: string; blockedBy: unknown | null }[];
  /** A warning only; nothing is cut at the boundary. */
  runsPastShowChange: { at: string; show: string | null; bySec: number } | null;
}

/** POST /dj/skip. `reason`/`error` are set only when a targeted skip was refused (HTTP 409). */
export interface SkipResult {
  ok: boolean;
  /** The queued pick had to be committed first, and whether it confirmed in time. */
  pending?: boolean;
  committed?: boolean;
  reason?: string;
  error?: string;
  /** What now-playing names, on a refusal. */
  onAirId?: string | null;
}

export interface SfxPlayResult {
  ok: boolean;
  name: string;
}

export interface JinglePlayResult {
  ok: boolean;
  filename: string;
}

export class SubwaveClient {
  constructor(private readonly config: SubwaveConfig) {}

  private get hasAdminCreds(): boolean {
    return Boolean(this.config.forwardAuth || (this.config.adminUser && this.config.adminPass));
  }

  private get hasStationCreds(): boolean {
    return Boolean(this.config.forwardStationAuth || this.config.stationPassword);
  }

  // The station gate reads three shapes (util/listener-auth.stationAuthCandidate);
  // the explicit header is the one an API client should send, so send that.
  private stationHeader(): Record<string, string> {
    const token = this.config.forwardStationAuth || this.config.stationPassword;
    return token ? { "x-station-auth": token } : {};
  }

  private authHeader(): Record<string, string> {
    if (this.config.forwardAuth) return { authorization: this.config.forwardAuth };
    if (!(this.config.adminUser && this.config.adminPass)) return {};
    const raw = `${this.config.adminUser}:${this.config.adminPass}`;
    return { authorization: `Basic ${Buffer.from(raw).toString("base64")}` };
  }

  /** Core fetch wrapper: timeout, JSON parsing, and agent-readable errors. */
  private async call<T>(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      admin?: boolean;
      station?: boolean;
      allowStatuses?: number[];
    } = {},
  ): Promise<T> {
    const url = `${this.config.baseUrl}${path}`;

    let res: Response;
    try {
      res = await fetchWithTimeout(url, {
        method: init.method ?? "GET",
        timeoutMs: 15_000,
        bodyDeadline: true,
        headers: {
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(this.config.forwardIp ? { "x-forwarded-for": this.config.forwardIp } : {}),
          ...(init.admin ? this.authHeader() : {}),
          ...(init.station ? this.stationHeader() : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new SubwaveError(
        `Could not reach the SUB/WAVE controller at ${url} (${reason}). ` +
          `Check that the stack is running and reachable.`,
      );
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      // Not JSON is an answer the status still describes; no body in time is not.
      if (err instanceof Error && err.name === "AbortError") {
        throw new SubwaveError(`The SUB/WAVE controller at ${url} stopped answering part-way through its reply.`);
      }
      body = undefined;
    }
    const field = (key: string): string | undefined => {
      const v = body && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined;
      return typeof v === "string" ? v : undefined;
    };

    // Some endpoints use an error status as a meaningful answer (e.g. 404 from
    // GET /request/:id means "unknown request") — let the caller opt in.
    if (init.allowStatuses?.includes(res.status)) return body as T;

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after")) || undefined;
      throw new SubwaveError(
        field("message") ??
          `Rate limited — wait ${retryAfter ?? "a moment"}s before requesting again. ` +
            `The controller caps song requests at 1 per 20s and 8 per hour.`,
        retryAfter,
      );
    }

    // A station-gated endpoint rejects the STATION password, not the admin
    // one, so the recovery advice has to name a different secret — telling the
    // agent to supply admin credentials it may already have is a dead end.
    if ((res.status === 401 || res.status === 403) && init.station) {
      throw new SubwaveError(
        `This station is private and rejected the station password for ${path}. ` +
          (this.hasStationCreds
            ? `The station password provided to this MCP connection doesn't match the ` +
              `station's privacy password.`
            : `Provide the station's listener password to this MCP connection (an ` +
              `x-station-auth header for the HTTP endpoint, or SUBWAVE_STATION_PASSWORD ` +
              `for the stdio server).`),
      );
    }

    if (res.status === 401 || res.status === 403) {
      throw new SubwaveError(
        `The controller rejected admin credentials for ${path}. ` +
          (this.hasAdminCreds
            ? `The admin credentials provided to this MCP connection don't match the ` +
              `station's ADMIN_USER / ADMIN_PASS.`
            : `This is an admin-only tool. Provide the station's admin credentials to this ` +
              `MCP connection (an Authorization header for the HTTP endpoint, or ` +
              `SUBWAVE_ADMIN_USER / SUBWAVE_ADMIN_PASS for the stdio server).`),
      );
    }

    // 503 carries its own explanation — requests closed by the operator
    // (REQUESTS_DISABLED, the station switch, or a show on air that closes
    // them) or the zero-listener autopilot pause. Pass the controller's
    // message through rather than guessing which.
    if (res.status === 503) {
      throw new SubwaveError(
        field("message") ??
          field("error") ??
          `The station declined the call (HTTP 503) — requests may be closed or the DJ paused.`,
      );
    }

    if (!res.ok) {
      throw new SubwaveError(field("error") ?? field("message") ?? `HTTP ${res.status} from ${path}`);
    }

    return body as T;
  }

  // -------------------------------------------------------------- public --

  /** GET /health — liveness probe; resolves to true when the stream is on-air. */
  async health(): Promise<boolean> {
    const body = await this.call<{ status?: string }>("/health");
    return body.status === "on-air";
  }

  /** GET /now-playing — current track, station context, listener counts. */
  async nowPlaying(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/now-playing");
  }

  /** GET /state — upcoming queue and recent history (public; no booth log). */
  async state(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/state");
  }

  /**
   * GET /debug/dj-log — the newest booth-log lines, admin-gated. Null without
   * admin credentials, when they are refused or locked out, or against a
   * controller that predates the route, so the state tool degrades to the
   * public view instead of failing.
   */
  async boothLog(): Promise<unknown[] | null> {
    if (!this.hasAdminCreds) return null;
    const body = await this.call<{ djLog?: unknown }>("/debug/dj-log", {
      admin: true,
      allowStatuses: [401, 403, 404, 429],
    });
    return Array.isArray(body?.djLog) ? body.djLog : null;
  }

  /** GET /schedule — shows, personas, and the weekly schedule grid. */
  async schedule(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/schedule");
  }

  /** GET /session — the live DJ session and its recent transcript turns. */
  async session(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/session");
  }

  /** POST /request — submit a song request; returns a 202 receipt to poll. */
  async requestSong(text: string, requester?: string): Promise<RequestSubmission> {
    return this.call<RequestSubmission>("/request", {
      method: "POST",
      body: { text, name: requester },
    });
  }

  /** GET /request/:id — poll the outcome of a submitted request. */
  async requestStatus(id: string): Promise<RequestStatus> {
    // 404 here means "unknown id" (pruned or lost to a restart), not an error.
    return this.call<RequestStatus>(`/request/${encodeURIComponent(id)}`, {
      allowStatuses: [404],
    });
  }

  // --------------------------------------------------------------- admin --

  /** POST /dj/say — make the DJ speak on-air, optionally over a stinger. */
  async djSay(
    text: string,
    mode: "raw" | "styled",
    kind: "dj-speak" | "link",
    sfx?: string,
    before?: string,
  ): Promise<DjSayResult> {
    return this.call<DjSayResult>("/dj/say", {
      method: "POST",
      admin: true,
      body: { text, mode, kind, ...(sfx ? { sfx } : {}), ...(before ? { before } : {}) },
    });
  }

  /** POST /dj/segment — fire a scripted voice segment on demand, or place it
   *  before a queued track (`before`, a row's qid). */
  async djSegment(type: string, before?: string): Promise<DjSegmentResult> {
    return this.call<DjSegmentResult>("/dj/segment", {
      method: "POST",
      admin: true,
      body: { type, ...(before ? { before } : {}) },
    });
  }

  /** GET /dj/skills — the skill catalogue (built-in + operator skills). */
  async listSkills(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/dj/skills", { admin: true });
  }

  /** POST /dj/skill — run a named skill segment now (operator override). */
  async runSkill(name: string, before?: string): Promise<DjSkillResult> {
    return this.call<DjSkillResult>("/dj/skill", {
      method: "POST",
      admin: true,
      body: { name, ...(before ? { before } : {}) },
    });
  }

  /** GET /dj/search?q= — deterministic library search (no LLM, no rate limit). */
  async searchLibrary(q: string): Promise<{ results: Record<string, unknown>[] }> {
    return this.call<{ results: Record<string, unknown>[] }>(
      `/dj/search?q=${encodeURIComponent(q)}`,
      { admin: true },
    );
  }

  /**
   * GET /similar-tracks — CLAP "sounds like this" neighbours for a seed track.
   * Station-gated, not admin-gated, and never an error for a missing
   * embedding: an empty `results` always arrives with a `reason`.
   */
  async similarTracks(params: { id?: string; q?: string; limit?: number }): Promise<{
    seed: { id: string; title: string | null; artist: string | null } | null;
    results: Record<string, unknown>[];
    reason: string;
    message: string | null;
  }> {
    const qs = new URLSearchParams();
    if (params.id) qs.set("id", params.id);
    if (params.q) qs.set("q", params.q);
    if (params.limit) qs.set("limit", String(params.limit));
    return this.call(`/similar-tracks?${qs.toString()}`, { station: true });
  }

  /** POST /dj/queue-track — queue an exact track from a search result. */
  async queueTrack(track: Record<string, unknown>): Promise<QueueTrackResult> {
    return this.call<QueueTrackResult>("/dj/queue-track", {
      method: "POST",
      admin: true,
      body: track,
    });
  }

  /** POST /dj/queue-block — queue a whole album or a block of an artist's tracks. */
  async queueBlock(body: Record<string, unknown>): Promise<QueueBlockResult> {
    return this.call<QueueBlockResult>("/dj/queue-block", {
      method: "POST",
      admin: true,
      body,
    });
  }

  /**
   * POST /dj/skip — force-end the current track (operator override). With
   * `expectId` the skip is targeted: the controller answers 409 rather than
   * skip when that track is no longer what is on air, returned as `ok: false`
   * with its reason. Without it, the bare skip sent exactly as before.
   */
  async skipTrack(expectId?: string | null): Promise<SkipResult> {
    if (!expectId) return this.call<SkipResult>("/dj/skip", { method: "POST", admin: true });
    const body = await this.call<SkipResult>("/dj/skip", {
      method: "POST",
      admin: true,
      body: { expectId },
      allowStatuses: [409],
    });
    return body.reason ? { ...body, ok: false } : body;
  }

  /** POST /dj/refresh-playlist — rebuild the fallback auto-playlist now. */
  async refreshPlaylist(): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>("/dj/refresh-playlist", { method: "POST", admin: true });
  }

  /** GET /sfx — the sound-effects library. */
  async listSfx(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/sfx", { admin: true });
  }

  /** POST /sfx/:name/play — fire a sound effect on-air now. */
  async playSfx(name: string): Promise<SfxPlayResult> {
    return this.call<SfxPlayResult>(`/sfx/${encodeURIComponent(name)}/play`, {
      method: "POST",
      admin: true,
    });
  }

  async listJingles(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>("/jingles", { admin: true });
  }

  /** POST /jingles/:filename/play — queue a jingle for the next boundary. */
  async playJingle(filename: string): Promise<JinglePlayResult> {
    return this.call<JinglePlayResult>(`/jingles/${encodeURIComponent(filename)}/play`, {
      method: "POST",
      admin: true,
    });
  }
}
