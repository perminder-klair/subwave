import { planStampCurrent, prepareEpisodeContext, preparationOpening, preparationPlanStamp, preparationPlanSubject, preparationSettled, preparationSkillAt, showPreparation } from './show-preparation.js';
import { skillEligible } from '../skills/eligibility.js';
// Keep episode plans and claimed beats on the session. Feature beats are
// claimed only after rendered speech is accepted by the queue; intros/outros
// keep their pre-air idempotency claim. Inject the queue to avoid an import cycle.

import { readdir, readFile, stat } from 'node:fs/promises';
import { config } from '../config.js';
import * as settings from '../settings.js';
import * as session from './session.js';
import type { SessionContext } from './session.js';
import type { QueueApi } from './queue.js';
import type { Persona } from './queue/types.js';
import * as dj from '../llm/dj.js';
import { runCapability, skillCatalog } from '../skills/_agent.js';
import { djCallsAllowed } from './listeners.js';
import { autoVoiceAllowed } from './voice-policy.js';
import { optionalSegmentsAllowed } from './dj-budget.js';
import { withTrace, logEvent } from '../observability/events.js';
import { zonedParts } from '../time.js';
import { takeoverShowId } from '../schemas/schedule.js';
import { HANDOVER_OFFSET_STEP_MINUTES } from '../schemas/settings.js';
import { handoverOffsetMinutes } from './handover-policy.js';
import { standInToken, withoutStandIns } from './stand-in-policy.js';
import { placementRefused } from './placed-line.js';
import { isRussianPersona } from '../llm/internal/prompts/ru-speech-guard.js';
import { buildProgrammeFeatureEvidence } from './programme-feature-context.js';
import { resolveProgrammeFormat } from './programme-format.js';
import { buildEpisodeBrief, episodeBriefIsCurrent, episodeBriefPrompt, type EpisodeBrief } from './episode-brief.js';
import { episodeCtaCopy, finalizeEpisodeIntroLines, finalizeEpisodeLines, finalizeEpisodeText, stripEpisodeCta } from './episode-cta.js';
import { completeProgrammeExchange } from './programme-exchange-policy.js';

// How long after the intro aired the generic hourly time-check stays
// suppressed: the intro owns the top of the show's first hour (#310).
const INTRO_SUPPRESSES_HOURLY_MS = 45 * 60 * 1000;

// Pure arc helpers, re-exported for callers.
import { showSpan, overrideSpan, planFeature, beatWindow } from './programme-pure.js';
export { showSpan, overrideSpan, planFeature, beatWindow };

// The episode's position/length at `now`. A live SHOW takeover (#930) IS the
// episode — the pinned show usually isn't in the grid at these hours, so
// showSpan can't see it. Otherwise the grid run.
function episodeSpan(now: Date): { index: number; total: number } {
  const ov = settings.getScheduleOverride(now.getTime());
  if (ov && takeoverShowId(ov)) return overrideSpan(ov, now.getTime());
  const { dow, hour } = zonedParts(now);
  return showSpan(settings.get().schedule, dow, hour);
}

// The beat due at this moment on the STATION clock. The outro's placement comes
// through the policy module, never read from settings here.
export function dueBeat(now = new Date()): 'feature' | 'outro' | null {
  return beatWindow(zonedParts(now).minute, handoverOffsetMinutes(), HANDOVER_OFFSET_STEP_MINUTES);
}

// The active programme show, but only once the session has rolled into it —
// beats must never fire against the previous session's state, so this keys off
// session identity, not the wall clock alone.
function activeEpisode(now = new Date()) {
  const show = settings.resolveActiveShow(now);
  if (!show?.programme) return null;
  const sess = session.getSession();
  if (!sess || sess.key !== `show:${show.id}`) return null;
  return { show, sess };
}

// The scheduler's segment row (segmentEligible) stands down on this so the
// generic segment director doesn't compete with the planned beats.
export function onAir(now = new Date()): boolean {
  return !!activeEpisode(now);
}

// The programme intro owns the top of the show's first hour: pending means it
// is about to air this tick, a recent stamp means it just did.
export function suppressHourly(now = new Date()): boolean {
  const ep = activeEpisode(now);
  const prog = ep && session.getProgramme();
  if (!prog) return false;
  if (!prog.beats?.intro) return true;
  return !!(prog.introAiredAt && now.getTime() - new Date(prog.introAiredAt).getTime() < INTRO_SUPPRESSES_HOURLY_MS);
}

// The most recent archived episode's angle for this show, so today's producer
// takes a different line. Best-effort; any miss is null.
async function previousAngle(showId: string): Promise<string | null> {
  try {
    const files = (await readdir(config.session.dir)).filter(f => f.endsWith('.json'));
    const stamped = await Promise.all(files.map(async f => {
      try { return { f, t: (await stat(`${config.session.dir}/${f}`)).mtimeMs }; } catch { return null; }
    }));
    const newest = stamped
      .filter((x): x is { f: string; t: number } => Boolean(x))
      .sort((a, b) => b.t - a.t)
      .slice(0, 12);
    for (const entry of newest) {
      try {
        const s = JSON.parse(await readFile(`${config.session.dir}/${entry.f}`, 'utf8'));
        if (s?.show?.id === showId && s?.programme?.plan?.angle) return String(s.programme.plan.angle);
      } catch {}
    }
  } catch {}
  return null;
}

// The capability menu the producer may build features from: enabled, ready,
// owned by the host persona, and co-hosted skills only when the episode has
// guests. A kind the beat cannot run plans an hour that falls to straight talk.
export function featureKindMenu(host: { skills?: string[] } | null | undefined, hasCohosts: boolean, preparationSkill: string | null = null): { kind: string; desc: string }[] {
  try {
    return skillCatalog()
      .filter((c) => c.enabled && c.ready)
      .filter((c) => !host?.skills || host.skills.includes(c.name))
      .filter((c) => skillEligible({ seeded: false, skill: c.name, enabled: { [c.name]: true }, personaSkills: host?.skills, requiresCohosts: c.cohosts, hasCohosts, preparationSkill }).allowed)
      .map((c) => ({ kind: c.kind, desc: c.description || c.label }));
  } catch {
    return [];
  }
}

// Attach episode state and generate its plan idempotently. Voice/budget gates leave it
// pending; generation failure selects fallback. Default now to the context time so look-ahead
// does not compare against the outgoing show.
interface PlanDeps {
  generateProgrammePlan?: typeof dj.generateProgrammePlan;
}

type ProgrammeShow = NonNullable<ReturnType<typeof settings.resolveActiveShow>>;
type AttachProgramme = (next: session.ProgrammeState, immediate?: boolean) => void;

function programmeIsOwned(prog: session.ProgrammeState): boolean {
  return session.getProgramme() === prog || session.getBoundaryProgramme() === prog;
}

async function fillPlan(
  show: ProgrammeShow,
  ctx: SessionContext,
  now: Date,
  prog: session.ProgrammeState,
  attach: AttachProgramme,
  { generateProgrammePlan = dj.generateProgrammePlan }: PlanDeps = {},
): Promise<void> {
  ctx = await prepareEpisodeContext(ctx);
  if (!programmeIsOwned(prog)) return;
  const occurrence = showPreparation.occurrence({ context: ctx });
  if (occurrence) {
    if (!prog.preparationOccurrence) {
      const retained = session.unexpiredProgrammeEpisodes(prog, now.getTime());
      const resumed = retained.find(episode => episode.preparationOccurrence?.id === occurrence.id);
      if (resumed) {
        prog = { ...resumed, interruptedEpisodes: retained.filter(episode => episode !== resumed) };
        attach(prog);
      }
    }
    const owner = session.getSession();
    const inferred = !prog.preparationOccurrence && owner?.key === `show:${show.id}`
      ? showPreparation.occurrence({ context: { ...ctx, at: owner.ctxAt ?? owner.startedAt } })
      : null;
    const legacy = inferred?.showId === show.id ? inferred : null;
    if (legacy && session.getProgramme() === prog) session.rememberOpeningOccurrence({ id: legacy.id, endsAt: legacy.endsAt });
    const previous = prog.preparationOccurrence ?? legacy
      ?? (occurrence.source === 'takeover' ? { id: 'legacy', endsAt: 0 } : null);
    const stampChanged = !prog.preparationOccurrence || previous?.id !== occurrence.id
      || prog.preparationOccurrence.endsAt !== occurrence.endsAt;
    if (previous && previous.id !== occurrence.id) {
      const retained = session.unexpiredProgrammeEpisodes({ ...prog,
        preparationOccurrence: { id: previous.id, endsAt: previous.endsAt } }, now.getTime());
      const resumed = retained.find(episode => episode.preparationOccurrence?.id === occurrence.id);
      prog = {
        ...(resumed ?? { status: 'pending', plan: null, beats: {}, introAiredAt: null }),
        interruptedEpisodes: retained.filter(episode => episode !== resumed),
      };
    }
    prog.preparationOccurrence = { id: occurrence.id, endsAt: occurrence.endsAt };
    if (stampChanged) attach(prog);
  }
  const view = showPreparation.read({ context: ctx });
  const planned = preparationPlanSubject(view);
  const subject = planned.grounded && !ctx.episodeEditorial ? '' : planned.subject;
  // A plan whose stamp is no longer current (a bare subject the catalogue has
  // since grounded) is replanned. The opening reads its angle through the same
  // check (planStampCurrent), so the two can't disagree.
  const stale = prog.status === 'ok' && !planStampCurrent(prog, ctx);
  if ((prog.preparationSubject || '') !== subject || stale) {
    prog.preparationSubject = subject;
    prog.status = 'pending';
    prog.plan = null;
    delete prog.preparationStamp;
    attach(prog);
  }
  ensureEpisodeBrief(show, ctx, prog, prog.plan, attach);
  if (prog.status !== 'pending') return;
  // A preparation still waiting on a retry has no subject to give the plan, and
  // a plan written now invents one (#2321). Stay pending: the beats fall back,
  // the greeting goes without an angle, and onPreparationChange replans at ready.
  if (!preparationSettled(view)) return;
  if (!autoVoiceAllowed()) return;  // station voice is off — no beat will air, so don't buy a plan
  if (!optionalSegmentsAllowed()) return;  // over budget — stay pending, retry later
  // One generation per episode at a time. The pick cycle and the preparation
  // listener both land here when a preparation turns ready; the second caller
  // waits for the first plan instead of buying another. A plan dropped as stale
  // leaves the episode pending, and the caller holding the current subject plans.
  for (let running = planning.get(prog); running; running = planning.get(prog)) {
    await running;
    if (prog.status !== 'pending' || !programmeIsOwned(prog) || (prog.preparationSubject || '') !== subject) return;
  }
  // A bare subject reaches the plan as a "name it, state no facts" brief.
  const planCtx = planned.grounded ? ctx : { ...ctx, episodeEditorial: planned.editorial };
  const generation = generatePlan(show, ctx, planCtx, now, prog, attach, subject, generateProgrammePlan);
  planning.set(prog, generation);
  try {
    await generation;
  } finally {
    planning.delete(prog);
  }
}

const planning = new WeakMap<session.ProgrammeState, Promise<void>>();

function ensureEpisodeBrief(
  show: ProgrammeShow,
  ctx: SessionContext,
  prog: session.ProgrammeState,
  plan: session.ProgrammeState['plan'] = prog.plan,
  attach?: AttachProgramme,
  immediate = false,
  replace = false,
): EpisodeBrief {
  const occurrenceId = prog.preparationOccurrence?.id
    ?? showPreparation.occurrence({ context: ctx })?.id
    ?? null;
  const preparationStamp = preparationPlanStamp(ctx);
  if (!replace && prog.episodeBrief
      && prog.episodeBrief.formatKind === (resolveProgrammeFormat(show)?.kind || String(show.segmentSkill || '').trim() || 'generic-programme')
      && episodeBriefIsCurrent(prog.episodeBrief, { occurrenceId, preparationStamp })) {
    return prog.episodeBrief;
  }
  const brief = buildEpisodeBrief({
    show,
    format: resolveProgrammeFormat(show),
    plan,
    draft: plan?.episodeBrief,
    preparationSubject: prog.preparationSubject,
    occurrenceId,
    preparationStamp,
  });
  prog.episodeBrief = brief;
  attach?.(prog, immediate);
  return brief;
}

async function generatePlan(
  show: ProgrammeShow,
  ctx: SessionContext,
  planCtx: SessionContext,
  now: Date,
  prog: session.ProgrammeState,
  attach: AttachProgramme,
  subject: string,
  generateProgrammePlan: typeof dj.generateProgrammePlan,
): Promise<void> {
  const stamp = preparationPlanStamp(ctx);
  const span = episodeSpan(now);
  // Span is measured from the show's FIRST hour; the plan covers what's left.
  const hoursLeft = Math.max(1, span.total - span.index);
  const roster = settings.getOnAirRoster(now);
  const pinned = String(show.segmentSkill || '').trim() || null;
  const prevAngle = await previousAngle(show.id);
  try {
    const plan = await withTrace({ kind: 'programme-plan', show: show.name }, () =>
      generateProgrammePlan({
        show,
        spanHours: hoursLeft,
        host: roster.host,
        guests: roster.guests,
        context: planCtx,
        previousAngle: prevAngle,
        skillKinds: pinned ? [] : featureKindMenu(roster.host, roster.guests.length > 0, preparationSkillAt(ctx)),
        pinnedKind: pinned,
      }));
    // A cap keeps the same object, including in-flight work. A later airing
    // owns a new object: a delayed producer must not replace its plan/beats.
    if (!programmeIsOwned(prog)) return;
    // The preparation moved on while the model was writing: this plan was
    // grounded on the old subject, so leave the episode pending for the new one.
    if ((prog.preparationSubject || '') !== subject) return;
    prog.status = 'ok';
    prog.plan = plan;
    prog.preparationStamp = stamp;
    ensureEpisodeBrief(show, ctx, prog, plan, attach, true, true);
    logEvent('programme.plan', { show: show.name, angle: plan?.angle || null });
  } catch (err) {
    if (!programmeIsOwned(prog) || (prog.preparationSubject || '') !== subject) return;
    prog.status = 'fallback';
    attach(prog, true);
    logEvent('programme.plan', { show: show.name, error: (err as Error).message });
  }
}

export async function ensurePlan(
  ctx: SessionContext,
  now = session.contextDate(ctx),
  deps: PlanDeps = {},
): Promise<void> {
  const ep = activeEpisode(now);
  if (!ep) return;
  let prog = session.getProgramme();
  if (!prog) {
    prog = { status: 'pending', plan: null, beats: {}, introAiredAt: null };
    session.attachProgramme(prog);
  }
  await fillPlan(ep.show, ctx, now, prog, session.attachProgramme, deps);
}

// Build the incoming episode while the final outgoing track is still live.
// The state rides the boundary handoff and transfers on the real session roll;
// attaching it to the current session would make the outgoing show inherit the
// incoming programme before the boundary.
export async function prepareBoundaryPlan(
  ctx: SessionContext,
  deps: PlanDeps = {},
): Promise<void> {
  const pending = session.pendingHandoff();
  if (!pending || !('incomingPersonaId' in pending)) return;
  const now = session.contextDate(ctx);
  const show = settings.resolveActiveShow(now);
  if (!show?.programme || pending.targetKey !== `show:${show.id}`) return;
  let prog = session.getBoundaryProgramme();
  if (!prog) {
    prog = { status: 'pending', plan: null, beats: {}, introAiredAt: null };
    session.attachBoundaryProgramme(prog);
  }
  await fillPlan(show, ctx, now, prog, (next, immediate) => {
    // It may have transferred from the boundary to the live session while the
    // producer was awaiting the model. Persist through its current owner.
    if (session.getProgramme() === prog || session.getProgramme() === next) session.attachProgramme(next, immediate);
    else session.attachBoundaryProgramme(next, immediate);
  }, deps);
}

// Intro — the top of the show. Fires from the same call sites as the persona
// handoff, AFTER runPersonaHandoff: when the boundary also changed personas the
// mic-pass already opened the show, so the standalone intro is skipped and just
// marked. Returns true when a standalone intro aired now.
export async function maybeRunIntro(
  queue: QueueApi,
  ctx: SessionContext,
  now = session.contextDate(ctx),
  _options: { opportunity?: boolean } = {},
): Promise<boolean> {
  const ep = activeEpisode(now);
  const prog = ep && session.getProgramme();
  if (!prog || prog.beats?.intro) return false;

  // A persona handoff at this boundary already opened the show on air.
  const handoffOpenedOccurrence = !prog.preparationOccurrence || !ep.sess.episodeOccurrenceId
    || prog.preparationOccurrence.id === ep.sess.episodeOccurrenceId;
  if (handoffOpenedOccurrence && ((ep.sess.rolledFrom && ep.sess.handoffAired)
      || ep.sess.boundaryHandoff?.targetKey === ep.sess.key)) {
    markIntroAired();
    return false;
  }
  // The mic-pass is still pending for this boundary and doubles as the intro;
  // airing the standalone intro now would duck mid-song and introduce the
  // episode twice. Stays pending — the boundary tick re-runs this after
  // runPersonaHandoff.
  if (session.pendingHandoff()) return false;
  // Voice off / over budget / quiet: stays pending and unmarked, so the intro
  // can still open the remaining hours if the gate reopens.
  if (!autoVoiceAllowed()) return false;
  if (!djCallsAllowed() || !optionalSegmentsAllowed()) return false;  // stays pending — may air later this hour
  // Claimed before air (see markProgrammeBeat): the hourly cron and the track
  // boundary both land here, and the claim is what stops both firing it. A
  // refused intro keeps the claim, or a model stuck on stand-ins is asked again
  // at every boundary, and gives back only the stamp: nothing opened the show,
  // so the hourly check has nothing to stand down for.
  markIntroAired();
  const spoken = await runIntro(queue, ctx, now, { automaticHostSpeech: true });
  if (spoken !== null) return true;
  if (session.getProgramme() === prog) {
    prog.introAiredAt = null;
    session.attachProgramme(prog);
  }
  return false;
}

// Mark the intro beat + stamp its air time (suppressHourly keys off the stamp).
// One helper so the autonomous and manual paths agree — a manual intro must
// also stand the generic hourly check down.
export function markIntroAired() {
  const prog = session.getProgramme();
  if (!prog) return;
  session.markProgrammeBeat('intro');
  prog.introAiredAt = new Date().toISOString();
  session.attachProgramme(prog);
}

// What a beat runner reports to the manual /dj/segment route: the words that
// reached the air path, or null when the queue refused them. Queue doubles
// return void, which reads as accepted.
function airedScript(outcome: { accepted: boolean } | void, script: string): string | null {
  return outcome?.accepted === false ? null : script;
}

function exchangeText(lines: { persona: { id?: string; name?: string }; text: string }[], castNames: string[]): string {
  return withoutStandIns(lines, castNames)
    .map(l => `${l.persona.name || l.persona.id || 'DJ'}: ${l.text}`)
    .join('\n');
}

function preparedProgrammeIntroLines(
  show: { name: unknown; topic?: unknown },
  plan: { angle?: unknown } | null,
  host: Persona,
  guests: Persona[],
  episodeSubject: unknown,
): { persona: Persona; text: string }[] {
  const copy = episodeCtaCopy(host.language);
  const subject = stripEpisodeCta(episodeSubject) || stripEpisodeCta(plan?.angle)
    || stripEpisodeCta(show.topic) || (isRussianPersona(host) ? 'вопрос этого выпуска' : 'the episode question');
  if (isRussianPersona(host)) {
    return [
      { persona: host, text: `Вы слушаете программу «${show.name}». С вами ${host.name}, рядом ${guests.map(g => g.name).join(', ')}.` },
      { persona: guests[0], text: `Сегодня у нас в центре ${subject}.` },
      { persona: host, text: copy.text },
    ];
  }
  return [
    { persona: host, text: `You are listening to "${show.name}". I am ${host.name}, joined by ${guests.map(g => g.name).join(', ')}.` },
    { persona: guests[0], text: `Today we are exploring ${subject}.` },
    { persona: host, text: copy.text },
  ];
}

async function deliverProgrammeExchange(
  queue: QueueApi,
  lines: { persona: Persona; text: string }[],
  kind: string,
  opts: Parameters<QueueApi['deliverExchange']>[2],
): Promise<Awaited<ReturnType<QueueApi['deliverExchange']>>> {
  if (typeof queue.deliverExchange === 'function') return queue.deliverExchange(lines, kind, opts);
  // Older test doubles expose only the established boolean API.
  return { accepted: await queue.announceExchange(lines, kind, opts) };
}

// Gate-free intro core — also the manual /dj/segment runner (via scheduler's
// wrapper, which re-marks the beat so the autonomous path never repeats it).
// `deps` is the generator seam for tests, as PlanDeps is for the plan.
export interface IntroDeps {
  generateProgrammeIntro?: typeof dj.generateProgrammeIntro;
  generateProgrammeExchange?: typeof dj.generateProgrammeExchange;
}

export async function runIntro(
  queue: QueueApi, ctx: SessionContext, now = new Date(),
  { automaticHostSpeech = false }: { automaticHostSpeech?: boolean } = {},
  { generateProgrammeIntro = dj.generateProgrammeIntro, generateProgrammeExchange = dj.generateProgrammeExchange }: IntroDeps = {},
): Promise<string | null> {
  const triggeredAtMs = Date.now();
  ctx = await prepareEpisodeContext(ctx);
  const show = settings.resolveActiveShow(now);
  if (!show?.programme) throw new Error('no programme show is on air');
  const prog = session.getProgramme();
  const episodeBrief = prog ? ensureEpisodeBrief(show, ctx, prog, prog.plan, session.attachProgramme, true) : null;
  // The same read as the handoff greeting (#2321): a chosen subject with no
  // angle while the preparation is unsettled, else a current plan's angle.
  const opening = preparationOpening(prog, ctx);
  const plan = prog?.plan ? { ...prog.plan, angle: opening.angle } : null;
  return withTrace({ kind: 'programme-intro', show: show.name }, async () => {
    const roster = settings.getOnAirRoster(now);
    const common = {
      show, plan, episodeBrief, context: ctx, episodeSubject: opening.subject,
      recap: queue.getDjRecap(), recentOpeners: queue.getRecentOpeners(),
    };
    if (roster.guests.length && roster.host) {
      const castNames = [roster.host, ...roster.guests].map(p => p.name);
      const candidates: { persona: Persona; text: string }[][] = [];
      try {
        const rawLines = await generateProgrammeExchange({ beat: 'intro', host: roster.host, guests: roster.guests, ...common });
        const lines = finalizeEpisodeIntroLines(
          withoutStandIns<{ persona: Persona; text: string }>(
            rawLines || [],
            castNames,
          ),
          roster.host,
        );
        if (completeProgrammeExchange(lines, roster.host.id)) candidates.push(lines);
      } catch (err) {
        queue.log('error', `Programme intro generation failed, using prepared exchange: ${(err as Error).message}`);
      }
      candidates.push(preparedProgrammeIntroLines(show, plan, roster.host, roster.guests, opening.subject));
      for (const lines of candidates) {
        const delivery = await deliverProgrammeExchange(queue, lines, 'programme-intro', {
          castNames,
          minLines: 3,
          minSpeakers: 2,
          streamLines: true,
          triggeredAtMs,
        });
        if (delivery?.accepted) return exchangeText(lines, castNames);
        if (delivery?.reason === 'boundary-taken' || delivery?.reason === 'host-stale') return null;
      }
      queue.log('error', 'Programme intro exchange could not be delivered; leaving the mandatory beat pending for retry');
      return null;
    }
    const soloHost = settings.getOnAirRoster(now).host;
    const speechOwner = automaticHostSpeech
      ? session.captureAutomaticHostSpeech(soloHost, now)
      : { persona: soloHost, hostSpeech: null };
    const script = stripEpisodeCta(await generateProgrammeIntro({ persona: speechOwner.persona, ...common }));
    const outcome = await queue.announce(script, 'programme-intro', {
      persona: speechOwner.persona,
      meta: { personaId: speechOwner.persona?.id, personaName: speechOwner.persona?.name },
      hostSpeech: speechOwner.hostSpeech,
    });
    return airedScript(outcome, script);
  });
}

// Feature — the planned mid-hour segment. Cron-driven at :35 each show hour.
const featureRuns = new WeakMap<session.ProgrammeState, Set<string>>();

export async function featureTick(queue: QueueApi, ctx: SessionContext, now = new Date()): Promise<void> {
  const ep = activeEpisode(now);
  const prog = ep && session.getProgramme();
  if (!prog) return;
  const span = episodeSpan(now);
  const beat = `feature:${span.index}`;
  if (prog.beats?.[beat]) return;
  if (!autoVoiceAllowed()) return;  // station voice is off (manual /dj/segment still runs the beat)
  if (!djCallsAllowed() || !optionalSegmentsAllowed()) return;
  await ensurePlan(ctx, now);  // late plan (budget freed up mid-show) still helps
  const liveProg = session.getProgramme();
  if (!liveProg || liveProg.beats?.[beat]) return;
  const running = featureRuns.get(liveProg) ?? new Set<string>();
  if (running.has(beat)) return;
  running.add(beat);
  featureRuns.set(liveProg, running);
  try {
    const script = await runFeature(queue, ctx, { hourIndex: span.index, now, automaticHostSpeech: true });
    if (script !== null && session.getProgramme() === liveProg) session.markProgrammeBeat(beat);
  } catch (err) {
    queue.log('error', `Programme feature failed: ${(err as Error).message}`);
  } finally {
    running.delete(beat);
    if (!running.size) featureRuns.delete(liveProg);
  }
}

type ProgrammeFeatureOutcome =
  | 'no_data'
  | 'source_failure'
  | 'model_standdown'
  | 'placement_refused'
  | 'queued';

function programmeFeatureOutcome(
  queue: QueueApi,
  {
    show,
    hourIndex,
    capability,
    reason,
    detail = null,
    evidence = 'none',
  }: {
    show: { id?: unknown; name?: unknown };
    hourIndex: number;
    capability: string | null;
    reason: ProgrammeFeatureOutcome;
    detail?: string | null;
    evidence?: 'web' | 'none';
  },
) {
  const meta = {
    beat: `feature:${hourIndex}`,
    showId: String(show.id || ''),
    show: String(show.name || ''),
    capability,
    reason,
    evidence,
    detail: detail ? detail.slice(0, 500) : null,
  };
  queue.log(
    'scheduler',
    `[programme] ${meta.beat} ${reason} — capability=${capability || 'talk'} evidence=${evidence}${detail ? ` — ${detail}` : ''}`,
    meta,
  );
  logEvent('programme.feature.outcome', meta);
}

// Gate-free feature core. Resolution order: the show's pinned segmentSkill,
// else the plan's kind for this hour, both through the forced segment director
// with the feature topic as the brief. A source rubric that cannot stand up its
// external grounding stays silent; unrelated misses may use straight talk.
export async function runFeature(queue: QueueApi, ctx: SessionContext, { hourIndex = null, now = new Date(), automaticHostSpeech = false }: { hourIndex?: number | null; now?: Date; automaticHostSpeech?: boolean } = {}): Promise<string | null> {
  const triggeredAtMs = Date.now();
  ctx = await prepareEpisodeContext(ctx);
  const show = settings.resolveActiveShow(now);
  if (!show?.programme) throw new Error('no programme show is on air');
  const prog = session.getProgramme();
  const plan = prog?.plan || null;
  const episodeBrief = prog ? ensureEpisodeBrief(show, ctx, prog, plan, session.attachProgramme, true) : null;
  const idx = hourIndex ?? episodeSpan(now).index;
  const feature = planFeature(plan, idx);
  const topic = stripEpisodeCta(feature?.topic) || stripEpisodeCta(show.topic) || `the heart of "${show.name}"`;
  const pinned = String(show.segmentSkill || '').trim() || null;
  let kind = pinned || feature?.kind || null;
  // A producer-chosen kind is re-checked against the menu the producer is
  // offered (featureKindMenu: enabled, ready, host-owned, cohost-eligible), at
  // air time: the plan lives in session.json for the whole episode, so a skill
  // the operator disabled mid-show must not still air at the next feature beat.
  // The show's own pinned segmentSkill is the operator's choice and is not
  // second-guessed here.
  if (kind && !pinned) {
    const roster = settings.getOnAirRoster(now);
    const menu = featureKindMenu(roster.host, roster.guests.length > 0, preparationSkillAt(ctx));
    if (!menu.some((k) => k.kind === kind)) {
      queue.log('scheduler', `Programme feature capability "${kind}" is not on this show's capability menu (disabled, not ready, or not the host's) — airing straight talk instead`);
      kind = null;
    }
  }

  return withTrace({ kind: 'programme-feature', show: show.name, capability: kind || 'talk' }, async () => {
    let speaker = settings.pickOnAirSpeaker(now);
    const programmeEvidence = buildProgrammeFeatureEvidence(queue, ctx, {
      show,
      featureTopic: topic,
      angle: plan?.angle || null,
      episodeBrief,
    });
    const reserved = automaticHostSpeech && kind === preparationSkillAt(ctx);
    if (kind && !reserved) {
      try {
        const featureBrief = isRussianPersona(speaker)
          ? `Парный музыкальный выход программы «${show.name}»: построй живой диалог на вопросе выпуска и только на проверенных данных. ${episodeBrief ? episodeBriefPrompt(episodeBrief) : ''} Говори об отзвучавшем треке в прошедшем времени — без выдуманных биографий, встреч, концертов, цитат, личного опыта, объявления рубрик или гостей.`
          : `This segment is the planned feature of the programme "${show.name}". Today's feature: ${topic}${plan?.angle ? ` (episode angle: ${plan.angle})` : ''}. Build the segment around it.`;
        const run = await runCapability(kind, ctx, {
          brief: featureBrief,
          persona: speaker,
          // Programme beats keep their established ducked/boundary placement;
          // pause-and-talk is for director/skill segments, not the feature arc.
          pauseTalkEligible: false,
          automaticHostSpeech,
          deliveryKind: 'programme-feature',
          programmeEvidence,
          deliveryTriggeredAtMs: triggeredAtMs,
        });
        if (run.sourceIssue === 'source_failure') {
          programmeFeatureOutcome(queue, {
            show, hourIndex: idx, capability: kind, reason: 'source_failure',
            detail: run.reason, evidence: run.evidence || 'none',
          });
        }
        if (run.queued && run.text) {
          programmeFeatureOutcome(queue, {
            show, hourIndex: idx, capability: kind, reason: 'queued',
            detail: run.reason, evidence: run.evidence || 'none',
          });
          return run.text;
        }
        const runReason = run.outcome === 'no_data'
          ? 'no_data'
          : run.outcome === 'source_failure'
            ? 'source_failure'
            : run.outcome === 'placement_refused'
              ? 'placement_refused'
              : 'model_standdown';
        programmeFeatureOutcome(queue, {
          show, hourIndex: idx, capability: kind, reason: runReason,
          detail: run.reason, evidence: run.evidence || 'none',
        });
        if (run.outcome === 'placement_refused') return null;
        // Skill stood down for want of usable data (#1412). The beat is still
        // mandatory, so fall through to the local programme-evidence floor.
        queue.log(
          'scheduler',
          `Programme feature capability "${kind}" stood down (${run.reason || 'no usable data'}) — airing local programme evidence instead`,
        );
      } catch (err) {
        queue.log(
          'error',
          `Programme feature capability "${kind}" failed (${(err as Error).message}) — ${
            isRussianPersona(speaker) && pinned
              ? 'remaining silent for a Russian pinned show'
              : 'airing straight talk instead'
          }`,
        );
        programmeFeatureOutcome(queue, {
          show, hourIndex: idx, capability: kind, reason: 'model_standdown',
          detail: (err as Error).message, evidence: 'none',
        });
      }
    }
    // A press placed before a queued track that its row refused as the
    // capability placed it (placed-line.ts): the straight-talk floor would only
    // be refused again, after a second model call.
    if (placementRefused()) {
      programmeFeatureOutcome(queue, {
        show, hourIndex: idx, capability: kind, reason: 'placement_refused',
        detail: 'the programme feature was not placed', evidence: 'none',
      });
      return null;
    }
    const speechOwner = automaticHostSpeech
      ? session.captureAutomaticHostSpeech(speaker, now)
      : { persona: speaker, hostSpeech: null };
    speaker = speechOwner.persona;
    let script = '';
    try {
      script = stripEpisodeCta(await dj.generateProgrammeFeature({
        show, topic, plan, episodeBrief, persona: speaker, context: ctx,
        recap: queue.getDjRecap(), recentOpeners: queue.getRecentOpeners(),
      }));
    } catch (err) {
      queue.log('error', `Programme feature generation failed, using prepared local script: ${(err as Error).message}`);
    }
    if (!script) {
      const current = queue.current?.track;
      const angle = stripEpisodeCta(plan?.angle);
      script = isRussianPersona(speaker)
        ? `Вопрос этой части программы — ${topic}.${angle ? ` Сегодня мы смотрим на него так: ${angle}.` : ''}${current?.title ? ` Только что прозвучал трек «${current.title}»${current.artist ? ` от ${current.artist}` : ''}.` : ''} Нам важно услышать, как это меняет восприятие музыки.`
        : `This part of the programme turns on ${topic}.${angle ? ` Today's focus is ${angle}.` : ''}${current?.title ? ` We just heard "${current.title}"${current.artist ? ` by ${current.artist}` : ''}.` : ''} The point is to notice how that changes the listening.`;
    }
    const outcome = await queue.announce(script, 'programme-feature', {
      persona: speaker,
      meta: { personaId: speaker?.id, personaName: speaker?.name },
      hostSpeech: speechOwner.hostSpeech,
    });
    if (!outcome.accepted) {
      programmeFeatureOutcome(queue, {
        show, hourIndex: idx, capability: null, reason: 'placement_refused',
        detail: outcome.reason || 'queue refused the rendered segment', evidence: 'none',
      });
    } else {
      programmeFeatureOutcome(queue, {
        show, hourIndex: idx, capability: null, reason: 'queued',
        evidence: 'none',
      });
    }
    return airedScript(outcome, script);
  });
}

// Outro — the sign-off. Driven by the talk table's programme row in the show's
// FINAL hour, `handover.offsetMinutes` before the boundary (:55 by default).
export async function outroTick(queue: QueueApi, ctx: SessionContext, now = new Date()): Promise<void> {
  const ep = activeEpisode(now);
  const prog = ep && session.getProgramme();
  if (!prog || prog.beats?.outro) return;
  const span = episodeSpan(now);
  if (span.index !== span.total - 1) return;  // not the final hour yet
  if (!autoVoiceAllowed()) return;  // station voice is off (manual /dj/segment still runs the beat)
  if (!djCallsAllowed() || !optionalSegmentsAllowed()) return;
  try {
    const script = await runOutro(queue, ctx, now, { automaticHostSpeech: true });
    if (script !== null && session.getProgramme() === prog) session.markProgrammeBeat('outro');
  } catch (err) {
    queue.log('error', `Programme outro failed: ${(err as Error).message}`);
  }
}

// Gate-free outro core.
export async function runOutro(queue: QueueApi, ctx: SessionContext, now = new Date(), { automaticHostSpeech = false }: { automaticHostSpeech?: boolean } = {}): Promise<string | null> {
  const triggeredAtMs = Date.now();
  ctx = await prepareEpisodeContext(ctx);
  const show = settings.resolveActiveShow(now);
  if (!show?.programme) throw new Error('no programme show is on air');
  const prog = session.getProgramme();
  const plan = prog?.plan || null;
  const episodeBrief = prog ? ensureEpisodeBrief(show, ctx, prog, plan, session.attachProgramme, true) : null;
  // Tease whatever the grid says follows this show, if anything.
  const next = settings.resolveActiveShow(new Date(now.getTime() + 60 * 60 * 1000));
  const nextShowName = next && next.id !== show.id ? next.name : null;
  return withTrace({ kind: 'programme-outro', show: show.name }, async () => {
    const roster = settings.getOnAirRoster(now);
    const common = {
      show, plan, episodeBrief, context: ctx, nextShowName,
      recap: queue.getDjRecap(), recentOpeners: queue.getRecentOpeners(),
    };
    if (roster.guests.length && roster.host) {
      try {
        const rawLines = await dj.generateProgrammeExchange({ beat: 'outro', host: roster.host, guests: roster.guests, ...common });
        const castNames = [roster.host, ...roster.guests].map(p => p.name);
        const spokenLines = withoutStandIns<{ persona: Persona; text: string }>(
          rawLines?.map((line: any) => ({ ...line, text: stripEpisodeCta(line.text) })).filter((line: any) => line.text) || [],
          castNames,
        );
        const needsCta = !session.programmeCtaQueued();
        const lines = needsCta && spokenLines.length
          ? finalizeEpisodeLines(spokenLines, roster.host)
          : spokenLines;
        const complete = lines && completeProgrammeExchange(lines, roster.host.id);
        const delivery = complete ? await deliverProgrammeExchange(queue, lines, 'programme-outro', {
          castNames,
          minLines: 3,
          minSpeakers: 2,
          streamLines: true,
          triggeredAtMs,
        }) : null;
        if (delivery?.accepted) {
          if (needsCta) session.markProgrammeCtaQueued(now);
          return exchangeText(lines, castNames);
        }
      } catch (err) {
        queue.log('error', `Programme outro exchange failed, falling back solo: ${(err as Error).message}`);
      }
    }
    const soloHost = settings.getOnAirRoster(now).host;
    const speechOwner = automaticHostSpeech
      ? session.captureAutomaticHostSpeech(soloHost, now)
      : { persona: soloHost, hostSpeech: null };
    let rawScript: string;
    try {
      rawScript = await dj.generateProgrammeOutro({ persona: speechOwner.persona, ...common });
    } catch (err) {
      rawScript = isRussianPersona(speechOwner.persona)
        ? `Спасибо, что были с нами в этом эфире.${nextShowName ? ` Следующая программа — «${nextShowName}»` : ''}`
        : `Thank you for joining us for this show.${nextShowName ? ` "${nextShowName}" is up next` : ''}`;
      queue.log('error', `Programme outro generation failed — airing host fallback: ${(err as Error).message}`);
    }
    const needsCta = !session.programmeCtaQueued();
    const cleanScript = stripEpisodeCta(rawScript);
    const isSpeakable = !standInToken(cleanScript);
    const script = needsCta && isSpeakable
      ? finalizeEpisodeText(rawScript, speechOwner.persona)
      : cleanScript;
    const outcome = await queue.announce(script, 'programme-outro', {
      persona: speechOwner.persona,
      meta: { personaId: speechOwner.persona?.id, personaName: speechOwner.persona?.name },
      hostSpeech: speechOwner.hostSpeech,
    });
    if (outcome?.accepted !== false && needsCta) session.markProgrammeCtaQueued(now);
    return airedScript(outcome, script);
  });
}

// The one call both maybeRoll call sites make after runPersonaHandoff: attach +
// plan the episode, then air the intro if still pending. Returns true when a
// standalone intro aired. `now` follows ensurePlan's contextDate rule.
//
// `opportunity` passes through to maybeRunIntro (#1576) and has no default
// here on purpose: a new call site must state whether it is a handover moment.
export async function onSessionSettled(
  queue: QueueApi,
  ctx: SessionContext,
  now = session.contextDate(ctx),
  _options: { opportunity: boolean },
): Promise<boolean> {
  if (!activeEpisode(now)) return false;
  await ensurePlan(ctx, now);
  return maybeRunIntro(queue, ctx, now);
}
