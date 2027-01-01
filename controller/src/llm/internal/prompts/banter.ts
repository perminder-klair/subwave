// Generate the exchange in one call, then queue.announceExchange renders each
// persona's voice through the serialized chain. Speaker enums stay strict;
// repairing ids could air the wrong voice. castSpeakerIdRule mitigates rejection (#1512).

import { z } from 'zod';
import * as settings from '../../../settings.js';
import { soulBrief } from '../core/pure.js';
import { djObject } from '../strategy/object.js';
import { buildContextLines } from './context.js';
import { onAirLocationGrounding } from './grounding.js';
import * as library from '../../../music/library.js';
import { selectSleeveNotes, sleeveNotesFor } from './sleeve-notes.js';
import { cleanRuArtistName, cleanRuTrackTitle, countRuChatMentions, findRuSpeechViolations, isRussianPersona, normalizeRuExchangeLines, ruSpeechRetryNote, shouldAcceptRuRetry } from './ru-speech-guard.js';
import { episodeBriefPrompt } from '../../../broadcast/episode-brief.js';
import { episodeBriefEvidenceRefs } from '../../../broadcast/episode-brief.js';
import { programmeFormatPrompt, resolveProgrammeFormat } from '../../../broadcast/programme-format.js';
import { MIDSHOW_MAX_LINES, MIDSHOW_MIN_LINES, midshowDialogueRules, midshowDialogueSchema, populatedEvidenceRefs } from './dialogue.js';
import { stationYear } from '../../../broadcast/date-policy.js';
import { stripEpisodeCta } from '../../../broadcast/episode-cta.js';

// Same field set as the free-text script generators (scripts.ts): ambient
// weather stays out (issue #471 — it dominated every segment); the dedicated
// weather skill owns that beat.
const BANTER_CONTEXT_FIELDS = ['date', 'clock', 'time', 'festival', 'show'];

// The exchange stays short by construction: radio banter that runs past ~6
// lines stops being a break and starts being a podcast.
const MIN_LINES = 3;
const MAX_LINES = 6;
const FALLBACK_REASONS = new WeakMap<object, string>();

export function banterFallbackReason(lines: unknown): string | null {
  return lines && typeof lines === 'object'
    ? FALLBACK_REASONS.get(lines as object) ?? null
    : null;
}

function hostFallback(host: any, reason: string) {
  const language = String(host?.language || '').toLowerCase();
  const text = language.startsWith('ru')
    ? 'Музыка продолжается. Оставайтесь с нами.'
    : 'The music continues. Stay with us.';
  const lines = [{ persona: host, text }];
  FALLBACK_REASONS.set(lines, reason);
  return lines;
}

// Souls ride as briefs, not in full: this block repeats once per cast member
// (host + up to GUESTS_PER_SHOW guests), and it exists to tell the model who
// is in the room, not to hand each one their whole character document.
function castBlock(host: any, guests: any[]): string {
  const entry = (p: any, role: string) =>
    `- ${p.id} — ${p.name} (${role}): ${stripEpisodeCta(soulBrief(p.soul)) || 'no notes'}`;
  return [entry(host, 'HOST'), ...guests.map((g: any) => entry(g, 'GUEST'))].join('\n');
}

// The exchange's system prompt. Exported pure for the same reason as
// programme.ts's exchangeSystem: the station house rules have to be PROVABLY
// on this path (issue #1420 — they weren't), and a test that only asserts the
// block builder exists is exactly the regression it fails to catch.
export function banterSystem({ host, guests, show = null, episodeBrief = null }: any): string {
  const showClause = show?.name ? ` of "${show.name}"` : '';
  const lang = String(host?.language || '').trim() || 'English';
  // Primary language only (see personaLanguages): a guest's line is spoken
  // and scrubbed as the GUEST, who may not share the host's second script.
  const langClause = ` Everyone speaks ${lang} on air. ${settings.spokenProperNounDirective({ language: lang })}`;
  const programmeArc = episodeBrief
    ? `\n${episodeBriefPrompt(episodeBrief)}${programmeFormatPrompt(show)}\n${midshowDialogueRules({ host, guests })}`
    : '';
  const lineRule = episodeBrief
    ? `${MIDSHOW_MIN_LINES} to ${MIDSHOW_MAX_LINES} alternating turns, linked by intent, with genuine question/answer/reaction/callback.`
    : `${MIN_LINES} to ${MAX_LINES} lines total, at least two different speakers. Let the turn-taking breathe — it doesn't have to alternate mechanically, but nobody monologues.`;
  return `You write short on-air exchanges between the hosts${showClause} on a personal internet radio station, mid-show. This is people who know each other talking in one studio: quick, warm, a little loose — real speech, not sketch comedy or a scripted bit.

The cast (persona id — name (role): voice notes):
${castBlock(host, guests)}

Rules:
- ${lineRule}
- ${settings.castSpeakerIdRule()}
- Each speaker stays in THEIR OWN character per the voice notes. The host carries the room; guests chip in as themselves.
- Ground it in the moment you're given (the track playing, the hour, the show) — react, riff, disagree gently, tease. One thread, not a topic list.
- This is a conversation, NOT a link: do not introduce, back-announce, or name-drop the next track, do not read a station ident, do not announce the time.
- No greetings or sign-offs — the show is already rolling. No invented listener messages, callers, or events.
- ${onAirLocationGrounding()}
- Plain spoken words only: no stage directions, no asterisks, no emoji. Speaker names in supplied recap are reference-only: never prefix a spoken line with any speaker name or a name-and-colon label; the separate speaker field already routes each line to the right voice.${langClause}${settings.castHouseRulesBlock()}${programmeArc}`;
}

// Returns air-ready lines [{ persona, text }] in order, or null when the model
// couldn't produce a usable exchange (fewer than two lines or a single voice
// throughout — a monologue should go through the normal segment paths, not
// masquerade as banter).
export async function generateBanter({
  host, guests, show = null, current = null,
  context = null, recap = null, recentOpeners = null, episodeBrief = null,
}: any, {
  request = djObject,
}: { request?: typeof djObject } = {}) {
  const cast = [host, ...guests];
  const ids = cast.map((p: any) => p.id);
  const isRu = isRussianPersona(host);
  const authoredDialogue = Boolean(episodeBrief && resolveProgrammeFormat(show));
  const cleanArtist = isRu ? cleanRuArtistName(current?.artist) : String(current?.artist || '');
  const cleanTitle = isRu ? cleanRuTrackTitle(current?.title, cleanArtist) : String(current?.title || '');
  const dialogueEvidence: { track: Record<string, unknown> } = { track: {} };
  if (cleanTitle) dialogueEvidence.track.title = cleanTitle;
  if (cleanArtist) dialogueEvidence.track.artist = cleanArtist;

  const ctxLines = buildContextLines(context, { contextFields: BANTER_CONTEXT_FIELDS, steer: true });
  if (cleanTitle) ctxLines.push(`Track that just finished (this dialogue airs AFTER it ends, over a different track — if you mention it, speak strictly in PAST tense, NEVER say "playing now", "а теперь из..." or "listening to this right now", and NEVER promise what plays next): "${cleanTitle}" by ${cleanArtist || 'unknown'}`);
  if (isRu && current) {
    const libTrack = current?.id && typeof (library as any).getTrack === 'function' ? (library as any).getTrack(current.id) : null;
    const enriched = libTrack ? { ...libTrack, ...current, genres: current?.genres ?? libTrack.genres } : current;
    const relevant = selectSleeveNotes(
      sleeveNotesFor(enriched, stationYear(context?.date), { russian: true }),
      true,
      { showName: context?.activeShow?.name, showTopic: context?.activeShow?.topic || context?.episodeEditorial },
    );
    if (relevant[0]) {
      ctxLines.push(`Проверенная дополнительная деталь отзвучавшего трека: ${relevant[0]}`);
      dialogueEvidence.track.editorialFact = relevant[0];
    } else {
      ctxLines.push('Дополнительные сведения о записи отсутствуют. Не придумывай производство, архивную историю, инструменты или обстоятельства записи; можно говорить только об артисте, названии и теме программы.');
    }
  }
  if (isRu && !authoredDialogue) {
    ctxLines.push('Правила короткого включения в середине часа: РОВНО 2 короткие информативные реплики по одному предложению (ведущий и соведущий). Первый спикер называет отзвучавший трек и исполнителя и может добавить только одну проверенную дополнительную деталь. Второй коротко возвращает слушателя к следующему музыкальному блоку. СТРОГО БЕЗ выдуманных оценок звука, вокала, мелодии, пульса, производства или архивной истории.');
  }
  const evidenceRefs = [...new Set([
    ...populatedEvidenceRefs(dialogueEvidence),
    ...episodeBriefEvidenceRefs(episodeBrief),
  ])];
  if (isRu && authoredDialogue) {
    ctxLines.push('Это тематический диалог выпуска, а не фиксация середины часа. Используйте только детали из карточки отзвучавшего трека; отсутствующее поле нельзя дополнять по памяти.');
    ctxLines.push(`Доступные сведения: ${evidenceRefs.join(', ')}.`);
  }
  if (recap) ctxLines.push(`Already said on air recently (do not repeat these topics or phrasing):\n${recap}`);
  if (recentOpeners?.length) ctxLines.push(`Recent opening words (start the first line differently): ${recentOpeners.join(' | ')}`);
  const prompt = `${ctxLines.join('\n')}\n\nWrite the exchange.`;
  const ordinarySchema = z.object({
    lines: z.array(z.object({
      speaker: z.enum(ids as [string, ...string[]]).describe('the persona id of who says this line, from the cast list'),
      text: z.string().min(1).max(400).describe('the spoken line only — one short factual sentence, with no speaker name or label prefix; the separate speaker field selects the voice'),
    })).min(isRu ? 2 : MIN_LINES).max(isRu ? 3 : MAX_LINES).describe('the exchange, in air order'),
  });
  const schema = authoredDialogue
    ? midshowDialogueSchema(ids, evidenceRefs, {
      priorText: [
        recap,
        episodeBrief && 'topic' in episodeBrief ? episodeBrief.topic : null,
        episodeBrief && 'mainQuestion' in episodeBrief ? episodeBrief.mainQuestion : null,
      ].filter((value): value is string => Boolean(String(value || '').trim())),
    })
    : ordinarySchema;
  const system = banterSystem({ host, guests, show, episodeBrief: authoredDialogue ? episodeBrief : null });

  const byId = new Map(cast.map((p: any) => [p.id, p]));
  const mapLines = (rawOut: any) => {
    const mapped = (rawOut?.lines || [])
      .map((l: any) => ({
        persona: byId.get(l.speaker),
        speaker: l.speaker,
        text: String(l.text || '').trim(),
        turnKind: l.turnKind,
        intent: l.intent,
        replyTo: l.replyTo,
        evidenceRef: l.evidenceRef,
      }))
      .filter((l: any) => l.persona && l.text);
    return isRu ? normalizeRuExchangeLines(mapped) : mapped;
  };

  let out: any;
  try {
    out = await request({
      system,
      prompt,
      schema,
      temperature: isRu ? 0.88 : 0.95,
      kind: 'generateBanter',
    });
  } catch (err) {
    try {
      out = await request({
        system: `${system}\n\nCRITICAL OUTPUT CONTRACT: return exactly one valid JSON object matching the supplied schema, with no prose, Markdown fence, commentary, or trailing text.`,
        prompt: `${prompt}\n\nReturn strict schema-valid JSON only.`,
        schema,
        temperature: 0,
        kind: 'generateBanterStrictRetry',
      });
    } catch (retryErr) {
      return hostFallback(
        host,
        `structured-json-retry-failed: ${(retryErr as Error).message || (err as Error).message}`,
      );
    }
  }

  let lines = mapLines(out);
  if (lines.length >= 2) {
    const ignoreNames = [cleanTitle, cleanArtist, show?.name].filter(Boolean);
    const evalBanter = (ls: any[]) => {
      if (!isRu) return [];
      const v = findRuSpeechViolations(ls.map((l: any) => l.text).join('\n'), { recap, ignoreNames });
      if (countRuChatMentions(ls) > 0) v.push('упоминание чата/заявок в середине часа');
      return v;
    };
    const dialogueIssues = (ls: any[]) => {
      if (!authoredDialogue) return [];
      const parsed = schema.safeParse({ lines: ls });
      return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
    };
    const violations = evalBanter(lines);
    const validationIssues = dialogueIssues(lines);
    if (violations.length || validationIssues.length) {
      const draftText = lines.map((l: any) => `${l.persona?.name || 'DJ'}: ${l.text}`).join('\n');
      try {
        const structureNote = validationIssues.length
          ? `\n\nREWRITE THE INVALID DIALOGUE. Keep the evidence and linked conversation, but vary each turn's meaning, stay within the schema's two-sentence and length bounds, and do not repeat the opening topic. Validation failures: ${validationIssues.join('; ')}.`
          : '';
        const retried = await request({
          system,
          prompt: `${prompt}${structureNote}${violations.length ? ruSpeechRetryNote(violations, draftText) : ''}`,
          schema,
          temperature: 0.85,
          kind: 'generateBanter',
        });
        const retryLines = mapLines(retried);
        const retrySpeakers = new Set(retryLines.map((l: any) => l.persona.id));
        if (retryLines.length >= 2 && retrySpeakers.size >= 2) {
          const retryViolations = evalBanter(retryLines);
          const retryIssues = dialogueIssues(retryLines);
          if (
            !retryIssues.length
            && (!violations.length || shouldAcceptRuRetry(violations, retryViolations))
          ) lines = retryLines;
        }
      } catch {
        // A failed rewrite cannot make invalid programme dialogue safe to air.
      }
    }
  }
  const speakers = new Set(lines.map((l: any) => l.persona.id));
  if (authoredDialogue && (lines.length < MIDSHOW_MIN_LINES || lines.length > MIDSHOW_MAX_LINES)) return null;
  if (authoredDialogue && !schema.safeParse({ lines }).success) return null;
  if (lines.length < 2 || speakers.size < 2) return null;
  return lines.map(({ persona, text }: any) => ({ persona, text }));
}
