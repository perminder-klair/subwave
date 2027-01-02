// The operator's on-air controls: say, voice drops, segments and skills run by
// hand, the station mode, fade, skip and stop speech, and the admin reads beside
// them. Manual triggers are an operator override: they bypass the shouldFire
// frequency gate and cooldowns.

import express from 'express';
import { showPreparation } from '../../broadcast/show-preparation.js';
import { requireAdmin } from '../../middleware/auth.js';
import { actorName } from '../../access/actor.js';
import { recordOperatorPress, SEGMENT_LABELS, withOperatorPress } from '../../broadcast/operator-lines.js';
import { MIX_DROP_REASON_LABELS, seamAskBodySchema, type SeamAskBody, type SeamAskRefusal } from '../../schemas/transitions.js';
import { operatorOnAir } from '../../middleware/operator-on-air.js';
import { readBoothFeed } from '../../broadcast/booth-feed.js';
import { audioUpload } from '../../middleware/upload.js';
import { queue } from '../../broadcast/queue.js';
import * as dj from '../../llm/dj.js';
import { withHoldBypass } from '../../llm/sdk.js';
import { runStationId, runHourlyCheck, runLink, runBanter, runProgrammeIntro, runProgrammeFeature, runProgrammeOutro, refreshAutoPlaylist } from '../../broadcast/scheduler.js';
import { runCapability } from '../../skills/_agent.js';
import { loadedCapabilities } from '../../skills/loader.js';
import * as sfxLib from '../../broadcast/sfx.js';
import { VERBATIM_META } from '../../broadcast/prompt-memory.js';
import { DROP_MAX_BYTES, DropRefused, dropBoothText, dropCapability, importDrop, newDropId, PLACED_DIR } from '../../broadcast/voice-drop.js';
import { newPlacement, placeableSegments, SEGMENT_PLACEMENT, withPlacement, type PlacementScope } from '../../broadcast/placed-line.js';
import { validateBody } from '../../middleware/validate.js';
import { setStationMode, stationModeView, switchHeldMessage } from '../../broadcast/station-mode.js';
import { stationModeBodySchema, type StationModeBody } from '../../schemas/station-mode.js';
import { rm } from 'node:fs/promises';
import { skipTrack } from '../../broadcast/liquidsoap-control.js';
import { programmePaused } from '../../broadcast/listeners.js';
import { getFullContext } from '../../context.js';
import {
  skipBodySchema,
  fadeBodySchema,
  type FadeBody,
  type FadeRefusalReason,
  type StopSpeechRefusalReason,
  type SkipBody,
  type SkipRefusalReason,
  DJ_SEGMENT_TYPES,
  isDjSegmentType,
  type DjSegmentType,
} from '../../schemas/dj.js';
import { SKIP_REFUSAL_MESSAGES } from '../../broadcast/skip-policy.js';

export const router = express.Router();

const SAY_TEXT_MAX = 500;
// Duck level: 'dj-speak' → say.txt (heavy duck, solo DJ moment);
// 'link' → intro.txt (light duck, voice over the track).
const SAY_KINDS = ['dj-speak', 'link'];

router.get('/dj/show-preparation', requireAdmin, async (_req, res) => {
  const context = await getFullContext();
  res.json({ status: showPreparation.read({ context }).status });
});

router.post('/dj/show-preparation/retry', requireAdmin, async (_req, res) => {
  try {
    const context = await getFullContext();
    const view = await showPreparation.retry({ context });
    res.json({ status: view.status });
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// Manual voice DJ. mode 'raw' speaks text verbatim, 'styled' has the LLM write it
// in persona first. `sfx` airs under the opening words and, being a manual
// trigger, ignores the settings.sfx.enabled autonomy toggle. A raw line is
// stamped verbatim so later prompts never read it back (#1908); a styled one is
// the model's own words and stays in its memory like any other segment.
router.post('/dj/say', requireAdmin, operatorOnAir, async (req, res) => {
  const text = (typeof req.body?.text === 'string' ? req.body.text : '').trim().slice(0, SAY_TEXT_MAX);
  if (!text) return res.status(400).json({ error: 'text is required' });

  const kind = SAY_KINDS.includes(req.body?.kind) ? req.body.kind : 'dj-speak';
  const mode = req.body?.mode === 'styled' ? 'styled' : 'raw';

  // Validate up front so a typo is a 400, not a silent no-op inside playSfx
  // after the voice has already been rendered.
  const sfxName = (typeof req.body?.sfx === 'string' ? req.body.sfx : '').trim();
  if (sfxName && !(await sfxLib.getPath(sfxName))) {
    const names = (await sfxLib.list()).map(e => e.name).join(', ');
    return res.status(400).json({ error: `unknown sound effect: ${sfxName}${names ? `. Available: ${names}` : ''}` });
  }
  const placement = placementFor(req.body, res, 'say', { sfx: sfxName || null });
  if (placement === undefined) return;

  try {
    // An operator press goes through a paused model or voice (llm/sdk
    // withHoldBypass): manual triggers skip every automatic gate.
    const outcome = await placedOrNow(placement, () => withHoldBypass(async () => {
      let spoken = text;
      if (mode === 'styled') {
        spoken = await dj.generateAdLib({
          instruction: text,
          context: await getFullContext(),
          recap: queue.getDjRecap(),
          recentOpeners: queue.getRecentOpeners(),
        });
      }
      // A styled line's presenter names come from the operator's instruction when
      // it names them: the off-air-presenter guard takes the instruction as the
      // line's credits, as generateAdLib's writer does (host-name-policy.ts).
      // The booth line for this press is written when the line airs, beside it
      // (operator-lines.ts); a line that never airs writes none.
      return { spoken, ...(await withOperatorPress({ action: 'say' }, () =>
        queue.announce(spoken, kind, mode === 'raw' ? { meta: { ...VERBATIM_META } } : { credits: [text] }))) };
    }));
    const { spoken } = outcome;
    // Only a styled line can be one (raw is exempt). No voice, so no effect
    // under it, and an error so the Say box keeps the text for a retry.
    if (outcome.reason === 'stand-in') {
      return res.status(502).json({ error: 'the DJ wrote a stand-in, not a line, so nothing aired' });
    }
    // The instruction's own names are the line's (the writer was handed them),
    // so this is a word from another writing system the model slipped in.
    if (outcome.reason === 'script-leak') {
      return res.status(502).json({ error: 'the DJ\'s line slipped into another writing system, so nothing aired' });
    }
    // A presenter of this station who is not on the air, named in the line
    // though the instruction did not name them.
    if (outcome.reason === 'wrong-host') {
      return res.status(502).json({ error: 'the DJ\'s line named another presenter who is not on the air, so nothing aired' });
    }
    if (placement) {
      if (answerPlacement(res, placement, { mode, kind, spoken, sfx: sfxName || null })) return;
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    if (sfxName) void queue.playSfx(sfxName, { underVoice: true });
    res.json({ ok: true, mode, kind, spoken, sfx: sfxName || null });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/say failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Voice drops (broadcast/voice-drop.ts): the operator's own recording, aired
// like a RAW line. A console reads GET first, and an older station's 404 is
// its answer that drops aren't taken here.
// `places` (placed-line.ts) is how a console knows this station places a
// say, segment or skill with `before`: an older station's answer lacks it.
router.get('/dj/drop', requireAdmin, async (_req, res) => {
  res.json({
    ...(await dropCapability()),
    places: { say: true, segments: placeableSegments(DJ_SEGMENT_TYPES), skill: true },
  });
});

// Every press placed in the queue, with its words: drops and lines, in queue
// order then airing order. Admin only; the public GET /state shows a placed
// line's id, kind and length on its row, never words that have not aired.
router.get('/dj/placed', requireAdmin, (_req, res) => {
  res.json({ placed: queue.placedRead() });
});

// Why a placed drop's change can't take it (place or take back). A row whose
// bed is already queued is taken back and sent again when its drops no longer
// fit that bed (queue.refitBedForDrops), which a queue edit's refusals can stop.
const DROP_REFUSALS = {
  'not-queued': 'that track is no longer queued',
  airing: 'that track has started, so its change has passed',
  'break-armed': 'a pause-and-talk break is armed in the queue behind that track, so its bed cannot be resized',
  'mixer-busy': 'the mixer is busy; try again',
} as const;

// The placement a say, segment or skill asks for with `before`
// (placed-line.ts): null to air now (absent or ''), undefined once it has
// answered a refusal. Refused before a model or a voice runs: 400 when
// `before` is not a string or `notPlaceable` names why the press can't wait,
// 409 when the row can't take it now. placeVoice asks the row again as the
// words are placed.
function placementFor(
  body: unknown,
  res: express.Response,
  press: PlacementScope['press'],
  { sfx = null, notPlaceable }: { sfx?: string | null; notPlaceable?: () => string | null } = {},
): PlacementScope | null | undefined {
  const raw = (body as { before?: unknown } | null)?.before;
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    res.status(400).json({ error: 'before must be a queued row\'s qid' });
    return undefined;
  }
  const before = raw.trim();
  if (!before) return null;
  const why = notPlaceable?.() ?? null;
  if (why) {
    res.status(400).json({ error: why, reason: 'not-placeable' });
    return undefined;
  }
  const refused = queue.placeRefusalFor(before);
  if (refused) {
    res.status(409).json({ error: DROP_REFUSALS[refused], reason: refused });
    return undefined;
  }
  return newPlacement(before, press, { sfx });
}

// Run `fn` placed when there is a placement, else as it always ran.
function placedOrNow<T>(placement: PlacementScope | null, fn: () => Promise<T>): Promise<T> {
  return placement ? withPlacement(placement, fn) : fn();
}

// The refusal a placement met as it was placed (409, or 503 mixer-busy).
// True when it answered.
function answerPlacementRefusal(res: express.Response, placement: PlacementScope): boolean {
  const out = placement.outcome;
  if (!out || out.ok) return false;
  res.status(out.reason === 'mixer-busy' ? 503 : 409).json({ error: DROP_REFUSALS[out.reason], reason: out.reason });
  return true;
}

// A say's answer once its line was placed, or the refusal it met. True when it
// answered.
function answerPlacement(res: express.Response, placement: PlacementScope, extra: Record<string, unknown> = {}): boolean {
  if (answerPlacementRefusal(res, placement)) return true;
  const out = placement.outcome;
  if (!out?.ok) return false;
  res.json({ ok: true, ...extra, placed: { id: placement.id, before: placement.before, durationSec: out.durationSec } });
  return true;
}

// The take arrives as the multipart field `file`. Without `before` it airs at
// once over the lowered music, on the voice chain behind any speech already
// queued. With `before` (a queued row's qid, as GET /state names it) it waits
// in the queue and airs at the change into that track, in place of its link.
router.post('/dj/drop', requireAdmin, operatorOnAir, audioUpload('file', DROP_MAX_BYTES), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'file is required' });
  const before = typeof req.body?.before === 'string' ? req.body.before.trim() : '';
  let drop: { wavPath: string; durationSec: number };
  try {
    drop = await importDrop(file.buffer, file.originalname, before ? { dir: PLACED_DIR } : {});
  } catch (err) {
    if (err instanceof DropRefused) return res.status(err.status).json({ error: err.message });
    queue.log('error', `/dj/drop import failed: ${(err as Error).message}`);
    return res.status(500).json({ error: (err as Error).message });
  }
  if (before) {
    const by = actorName();
    const placed = await queue.placeDrop(before, { id: newDropId(), wavPath: drop.wavPath, durationSec: drop.durationSec, ...(by ? { by } : {}) });
    if (!placed.ok) {
      await rm(drop.wavPath, { force: true });
      return res.status(placed.reason === 'mixer-busy' ? 503 : 409).json({ error: DROP_REFUSALS[placed.reason], reason: placed.reason });
    }
    const id = placed.item.drops!.at(-1)!.id;
    return res.json({ ok: true, placed: { id, before, durationSec: drop.durationSec } });
  }
  try {
    // The booth line for this press is written when the drop airs, beside it
    // (operator-lines.ts); a drop that never airs writes none.
    const outcome = await withOperatorPress({ action: 'drop' }, () =>
      queue.announce(dropBoothText(drop.durationSec), 'dj-speak', { clip: drop.wavPath, meta: { ...VERBATIM_META } }));
    if (!outcome.accepted) {
      await rm(drop.wavPath, { force: true });
      return res.status(502).json({ error: 'nothing aired, see the booth log' });
    }
    res.json({ ok: true, durationSec: drop.durationSec, deferred: outcome.deferred });
  } catch (err) {
    await rm(drop.wavPath, { force: true });
    queue.log('error', `/dj/drop failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// Takes a placed drop, or a placed say, segment or skill (placed-line.ts: every
// clip of the press, by the id it was placed with), back out of the queue,
// before its change starts. Both
// refusals are 409, as a queue edit's are: `airing` once its change has
// started, `not-queued` once it aired, went with its row, or never was.
router.delete('/dj/drop/:id', requireAdmin, operatorOnAir, async (req, res) => {
  const removed = await queue.removeDrop(req.params.id);
  if (removed.ok) return res.json({ ok: true });
  res.status(removed.reason === 'mixer-busy' ? 503 : 409).json({
    error: removed.reason === 'not-queued' ? 'that drop or line is no longer in the queue' : DROP_REFUSALS[removed.reason],
    reason: removed.reason,
  });
});

// Fire a voice segment on demand. Keyed on the one list (schemas/dj.ts
// DJ_SEGMENT_TYPES), so a type there without a runner does not compile.
const SEGMENTS: Record<DjSegmentType, () => Promise<string | null>> = {
  'station-id': runStationId,
  hourly: runHourlyCheck,
  link: runLink,
  // Needs a show with guests on air; ignores the show's banter toggle.
  banter: runBanter,
  // Need a programme show on air; bypass the listener/budget gates and the
  // beat-already-aired flags like every manual trigger.
  'programme-intro': runProgrammeIntro,
  'programme-feature': runProgrammeFeature,
  'programme-outro': runProgrammeOutro,
};

router.post('/dj/segment', requireAdmin, operatorOnAir, async (req, res) => {
  const type = req.body?.type;
  // The list, never a property lookup: `SEGMENTS[type]` also answered an
  // inherited name ("constructor") with a function that was not a runner.
  if (!isDjSegmentType(type)) {
    return res.status(400).json({ error: `type must be one of: ${DJ_SEGMENT_TYPES.join(', ')}` });
  }
  const run = SEGMENTS[type];
  // Placed (placed-line.ts): only a segment that is not about the moment it
  // is written in, and only before a row that can take it now.
  const placement = placementFor(req.body, res, 'segment', {
    notPlaceable: () => {
      const rule = SEGMENT_PLACEMENT[type];
      return rule.placeable ? null : `a ${SEGMENT_LABELS[type].toLowerCase()} can't be placed: ${rule.why}`;
    },
  });
  if (placement === undefined) return;
  try {
    // null: the queue refused the line. An error, not a success in the words of
    // a line that never aired: the dash toast prints `spoken` as "on air", and
    // the booth log already says why.
    // Its booth line is written when the line airs (operator-lines.ts).
    const spoken = await placedOrNow(placement, () => withHoldBypass(() => withOperatorPress({ action: 'segment', type }, () => run())));
    if (placement) {
      if (spoken !== null && answerPlacement(res, placement, { type, spoken })) return;
      if (answerPlacementRefusal(res, placement)) return;
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    if (spoken === null) return res.status(502).json({ error: 'nothing aired, see the booth log' });
    res.json({ ok: true, type, spoken });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/segment ${type} failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Hold through generation and delivery, including when a client retries a slow request.
const manualSkillRuns = new Set<string>();
// Run a named skill on demand (operator override).
router.post('/dj/skill', requireAdmin, operatorOnAir, async (req, res) => {
  const name = req.body?.name;
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: 'name is required' });
  }
  const cap = loadedCapabilities().find(c => c.kind === name || c.skill === name);
  const key = cap?.kind || name;
  if (manualSkillRuns.has(key)) return res.status(409).json({ error: 'This skill is already running; wait for it to finish.' });
  // Placed (placed-line.ts): the skill writes without the clock reading or
  // the track on air now, and one with nothing to say without them stands down.
  // A show-notebook skill commits each turn only as the mixer starts it, so
  // its words can't wait before a queued track.
  const placement = placementFor(req.body, res, 'skill', {
    notPlaceable: () => (cap?.notebook ? 'a show-notebook skill can\'t be placed: its memory commits only as each turn airs' : null),
  });
  if (placement === undefined) return;
  manualSkillRuns.add(key);
  try {
    // `aired: false` is a 200, not an error: the skill ran and had nothing worth
    // saying (#1412), and the operator gets the reason.
    // Its booth line is written when the line airs (operator-lines.ts); a run
    // with nothing to say writes none. Never the skill's name: skills stay off
    // the public reads.
    const run = await placedOrNow(placement, () =>
      withHoldBypass(() => withOperatorPress({ action: 'skill' }, async () => runCapability(name, await getFullContext()))));
    if (placement && answerPlacementRefusal(res, placement)) return;
    // With `before`, a line that was written is placed: `placed` says where.
    // `aired: false` still means the skill had nothing worth saying.
    if (placement && run.aired && !placement.outcome?.ok) {
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    res.json({
      ok: true,
      name,
      aired: run.aired,
      queued: run.queued,
      deferred: run.deferred,
      spoken: run.text,
      reason: run.reason,
      ...(placement
        ? { placed: placement.outcome?.ok ? { id: placement.id, before: placement.before, durationSec: placement.outcome.durationSec } : null }
        : {}),
    });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/skill ${name} failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  } finally {
    manualSkillRuns.delete(key);
  }
});

// Rebuild the Liquidsoap fallback auto-playlist now.
router.post('/dj/refresh-playlist', requireAdmin, async (req, res) => {
  try {
    await refreshAutoPlaylist();
    res.json({ ok: true });
  } catch (err) {
    queue.log('error', `/dj/refresh-playlist failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Toggle between-track DJ links (mirrors POST /auto-pick).
// Like /auto-pick, a switch within Auto: outside it, reported off and a write
// refused with the stored switch untouched (routes/settings/station.ts).
router.post('/dj/auto-link', requireAdmin, (req, res) => {
  const mode = stationModeView();
  if (typeof req.body?.on === 'boolean') {
    if (mode.runsAs !== 'auto') {
      return res.status(409).json({ error: switchHeldMessage('auto-link', mode), autoLink: false, mode });
    }
    queue.autoLink = req.body.on;
  }
  queue.log('scheduler', `auto-link ${queue.autoLink ? 'enabled' : 'disabled'}`);
  res.json({ autoLink: queue.effectiveAutoLink(), mode });
});

// The station mode (subwave-pro#25, broadcast/station-mode.ts). Its own on-air
// route, not a settings field: a token with the `air` scope will be allowed to
// switch it (S6), never the admin settings write. Setting the mode it already
// has changes and stamps nothing, but is still an on-air press, so it restarts
// the auto-return clock (S19, operatorOnAir); both answers carry that clock as
// `autoReturn`. The surface is the web admin when the request carries
// X-Subwave-Console (lib/adminAuth.ts sends it), else the API.
router.get('/dj/mode', requireAdmin, (_req, res) => {
  res.json(stationModeView());
});

router.post('/dj/mode', requireAdmin, operatorOnAir, validateBody(stationModeBodySchema), async (req, res) => {
  const { mode } = req.body as StationModeBody;
  try {
    const via = req.get('X-Subwave-Console') ? 'web-admin' : 'api';
    const { changed, view } = await setStationMode(mode, { reason: 'operator', via });
    res.json({ ...view, changed });
  } catch (err) {
    queue.log('error', `/dj/mode failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// The admin seam read (getsubwave/desktop#20): what the controller armed for
// each seam, the markers' start stamps, and the labels and drop reasons in the
// controller's own words (shape: schemas/transitions.ts seamReadSchema). Its
// own route rather than admin-only fields on GET /state, which is a public
// allowlist: none of this may join it. Answered from memory, so a console may
// read it once a second near a seam.
router.get('/dj/seam', requireAdmin, (_req, res) => {
  try {
    res.json(queue.seamRead());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// The console's booth feed: GET /session, plus the lines the operator stopped,
// marked `meta.cut` (#2759). Listeners never get those, so they can't ride the
// public read.
router.get('/dj/session', requireAdmin, (_req, res) => {
  res.json(readBoothFeed('operator'));
});

// Fade out now (S7, perminder-klair/subwave-pro#54; rules in
// broadcast/fade-policy.ts, the ramp in radio.liq's FADE OUT NOW block). Ends
// the track on air with a fade instead of skip's hard cut: the mixer ramps the
// music to silence over the station's fade length, then skips, so the next
// queued track (else the fallback) starts as the fade ends. Body: { expectId? },
// which makes it targeted, as for skip.
// 200 { ok, fade: { trackId, title, artist, startedAt, durationSec, next }, next:
// 'pending' | 'fallback' }: `pending` while the held pick is still being
// committed (the press never waits for it), and the seam read's `fade.next`
// then says `queued` or `fallback`. While it runs, GET /dj/seam carries `fade`; every
// seam read carries `fadeOut.durationSec`, which is how a console knows the
// station has this. Admin only; a token will need the `air` scope (S6).
const FADE_REFUSAL_MESSAGES: Record<FadeRefusalReason, string> = {
  ...SKIP_REFUSAL_MESSAGES,
  'programme-paused': 'the programme is paused (nobody is listening, or the station is off air) — nothing faded',
  ending: 'that track ends on its own sooner than a fade would — nothing faded',
  'already-fading': 'a fade is already running',
  'nothing-on-air': 'the station has no track on air it knows of — nothing faded',
  'blend-queued': 'a stem blend is queued behind this track, and it would bring the track back after the fade — nothing faded',
  'mixer-too-old': 'the mixer has no fade: rebuild the broadcast image (docker compose up -d --build broadcast)',
};

router.post('/dj/fade', requireAdmin, operatorOnAir, validateBody(fadeBodySchema), async (req, res) => {
  const { expectId } = req.body as FadeBody;
  try {
    const result = await queue.fadeOutNow(expectId ?? null);
    if (!result.ok) {
      queue.log('scheduler', `operator fade refused — ${FADE_REFUSAL_MESSAGES[result.reason]}`, { reason: result.reason, expectId });
      return res.status(result.reason === 'mixer-too-old' ? 503 : 409).json({
        error: FADE_REFUSAL_MESSAGES[result.reason],
        reason: result.reason,
        ...(result.onAirId !== undefined ? { onAirId: result.onAirId } : {}),
      });
    }
    recordOperatorPress({ action: 'fade', track: { title: result.fade.title, artist: result.fade.artist } });
    res.json({ ok: true, fade: result.fade, next: result.next });
  } catch (err) {
    queue.log('error', `/dj/fade failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message });
  }
});

// Stop speech (#2759; the fade in radio.liq's STOP SPEECH block). Fades out what
// the DJ is saying and drops the rest of that segment; the song plays on, and a
// pause-and-talk break or a bed gives way to the next one. Sound effects and an
// over-music jingle ID are left alone. No body.
// 200 { ok }. 409 { error, reason } when nothing was stopped, 503 on a mixer
// without the command. Admin only; a token needs the `air` scope.
const STOP_SPEECH_REFUSAL_MESSAGES: Record<StopSpeechRefusalReason, string> = {
  'no-speech': 'nothing is being said right now, so nothing was stopped',
  'programme-paused': 'the programme is paused (nobody is listening, or the station is off air), so nothing was stopped',
  'mixer-too-old': 'the mixer cannot stop speech: rebuild the broadcast image (docker compose up -d --build broadcast)',
};

router.post('/dj/speech/stop', requireAdmin, operatorOnAir, async (_req, res) => {
  try {
    const result = await queue.stopSpeech();
    if (!result.ok) {
      return res.status(result.reason === 'mixer-too-old' ? 503 : 409)
        .json({ error: STOP_SPEECH_REFUSAL_MESSAGES[result.reason], reason: result.reason });
    }
    // One booth line per stop: a second press while it fades stops nothing more.
    if (result.stopped !== 'already') recordOperatorPress({ action: 'stop-speech', midLine: result.stopped === 'line' });
    res.json({ ok: true });
  } catch (err) {
    queue.log('error', `/dj/speech/stop failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message });
  }
});

// The operator's transition ask (#2511; rules in broadcast/seam-ask-policy.ts).
// Body: { expectId, effect, side? }. Sets (or, with `effect: null`, clears)
// the operator's ask on one side of an upcoming track the drain has not
// reached, `expectId` naming it as /dj/fade names its own (asks ahead: the
// seam read marks those rows `takesAsk`): an entry gesture shapes the seam
// into it, an exit
// gesture the seam out of it; `normal` asks for a plain crossfade on `side`
// (default entry). It replaces the DJ's ask on that side at the drain, which
// judges it as it judges the DJ's.
// 200 { ok, trackId, side, effect, operatorAsk }: the track's ask as it now
// stands (null once neither side holds one). 409 { error, reason } when it
// changed nothing: `track-changed`, `handed-over`, or the drain's own strip
// code for a gesture it would take back. The seam read (GET /dj/seam) carries
// the ask as `operatorAsk`, and `askedBy` credits each side on its own.
// Admin only; a token needs the `air` scope (S6).
const SEAM_ASK_TARGET_MESSAGES = {
  'track-changed': 'that track is no longer in the queue — nothing changed',
  'handed-over': 'that track has already been handed to the mixer, so its seam is set — nothing changed',
} as const;

const seamAskRefusalMessage = (reason: SeamAskRefusal): string =>
  reason === 'track-changed' || reason === 'handed-over'
    ? SEAM_ASK_TARGET_MESSAGES[reason]
    : `the mixer would not air that here (${MIX_DROP_REASON_LABELS[reason].toLowerCase()}) — nothing changed`;

router.post('/dj/seam/ask', requireAdmin, operatorOnAir, validateBody(seamAskBodySchema), (req, res) => {
  const { expectId, effect, side } = req.body as SeamAskBody;
  try {
    const result = queue.askSeam(expectId, effect, side, actorName() ?? null);
    if (!result.ok) {
      const error = seamAskRefusalMessage(result.reason);
      queue.log('mix', `operator transition ask refused — ${error}`, { reason: result.reason, expectId, effect, side });
      return res.status(409).json({ error, reason: result.reason });
    }
    const track = result.item.track;
    recordOperatorPress({ action: 'transition', effect, side: result.side, track, ...(result.ahead ? { ahead: true } : {}) });
    res.json({ ok: true, trackId: track.id ?? null, side: result.side, effect, operatorAsk: track.operatorAsk ?? null });
  } catch (err) {
    queue.log('error', `/dj/seam/ask failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// Force-end the current track. Admin-only: there is no listener-facing skip.
// Commits the queued pick first (#1300) so the skip airs what the admin queue
// shows as next rather than an auto.m3u fill; the response says which happened.
//
// `expectId` (#2017) makes it a TARGETED skip: 409 with skip-policy's reason,
// nothing skipped, unless that track is still on air. Checked twice: before the
// commit, so a skip already moot forces no drain and waits out no 20s, and
// again after it, immediately before the telnet skip, because the song can end
// inside that wait. A refusal after the commit leaves the pick committed; it
// airs next anyway, as the admin queue shows. No id: the bare skip.
//
// Either kind is refused while the programme is frozen (`programme-paused`):
// at once on a pause the controller knows of, so no pick is committed hours
// before anyone hears it, and otherwise on the mixer's own answer. The mixer
// used to say OK there and skip only its silence.
router.post('/dj/skip', requireAdmin, operatorOnAir, validateBody(skipBodySchema), async (req, res) => {
  const { expectId } = req.body as SkipBody;
  const refuse = (
    refusal: { reason: SkipRefusalReason; onAirId?: string | null },
    prep: { pending: boolean; committed: boolean } = { pending: false, committed: false },
  ) => {
    const error = SKIP_REFUSAL_MESSAGES[refusal.reason];
    queue.log('scheduler', `operator skip refused — ${error}`, { reason: refusal.reason, expectId });
    // The operator meant to end a track and it played on: say so.
    recordOperatorPress({ action: 'skip-refused', reason: refusal.reason });
    return res.status(409).json({ error, reason: refusal.reason, onAirId: refusal.onAirId, pending: prep.pending, committed: prep.committed });
  };
  try {
    if (programmePaused()) return refuse({ reason: 'programme-paused' });
    if (expectId) {
      const refusal = await queue.skipTargetRefusal(expectId);
      if (refusal) return refuse(refusal);
    }
    const prep = await queue.commitBeforeSkip();
    if (expectId) {
      const refusal = await queue.skipTargetRefusal(expectId);
      if (refusal) return refuse(refusal, prep);
    }
    // The track the skip ends, read before it does.
    const skipped = queue.current?.track ?? null;
    if (await skipTrack() === 'paused') return refuse({ reason: 'programme-paused' }, prep);
    recordOperatorPress({ action: 'skip', track: skipped });
    if (prep.pending && !prep.committed) {
      queue.log('scheduler', `track skipped by operator — queued pick not confirmed in dj_queue after ${Math.round(prep.waitedMs / 1000)}s; the auto playlist may fill the slot first`);
    } else {
      queue.log('scheduler', 'track skipped by operator');
    }
    res.json({ ok: true, pending: prep.pending, committed: prep.committed });
  } catch (err) {
    queue.log('error', `/dj/skip failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});
