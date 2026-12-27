// Co-hosted skill prompt and dynamic output contract. The active show roster is
// the only speaker authority: skills/cohosted.ts maps its ids back to personas.

import { z } from 'zod';
import * as settings from '../../../settings.js';
import { soulBrief } from '../core/pure.js';
import { onAirLocationGrounding } from './grounding.js';

interface CastPersona {
  id: string;
  name?: string;
  soul?: string;
  language?: string;
}

export function cohostedSkillSchema(cast: CastPersona[]) {
  const ids = cast.map((p) => p.id) as [string, ...string[]];
  const line = z.object({
    speaker: z.enum(ids).describe('the exact immutable persona id of this speaker from the active cast'),
    text: z.string().trim().min(1).max(1200)
      .describe('this persona’s concise spoken contribution, with no name label or stage direction'),
  });

  return z.object({
    reason: z.string().describe('one short internal sentence explaining why this discussion should air, or why it should stand down'),
    air: z.boolean().describe('true to air the complete discussion; false only when there is no usable source material or nothing responsible to discuss'),
    lines: z.array(line).max(6).describe('when air is true: 1–6 contributions in speaking order, using only cast ids; when false: an empty array'),
  }).superRefine((value, ctx) => {
    if (!value.air) {
      if (value.lines.length) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'lines must be empty when air is false' });
      return;
    }
    if (!value.lines.length) {
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'at least one contribution is required when air is true' });
    }
  });
}

function castBlock(host: CastPersona, guests: CastPersona[]): string {
  const entry = (persona: CastPersona, role: string) =>
    `- ${persona.id} — ${persona.name || persona.id} (${role}): ${soulBrief(persona.soul) || 'no notes'}`;
  return [entry(host, 'HOST'), ...guests.map((guest) => entry(guest, 'GUEST CO-HOST'))].join('\n');
}

export function cohostedSkillSystem({ capability, host, guests, grounded = false }: {
  capability: { kind?: string; desc?: string };
  host: CastPersona;
  guests: CastPersona[];
  grounded?: boolean;
}): string {
  const lang = String(host.language || '').trim() || 'English';
  const grounding = grounded
    ? 'Build the discussion only from usable source data supplied to you or returned by the skill tool; if there is none, set air to false. Never fill gaps from memory or plausibility.'
    : 'Build the discussion from the skill brief and current moment. Do not invent quotes, listener messages, callers, or purported events.';
  return `You write one co-hosted between-track discussion for a personal internet radio station.

The active cast (persona id — name (role): voice notes):
${castBlock(host, guests)}

Skill "${capability.kind || 'discussion'}" brief:
${capability.desc || ''}

Rules:
- Return 1–6 concise contributions in natural speaking order. Use only the immutable persona ids listed above; never invent a speaker. Not every cast member needs to speak. Artists and track names from the supplied data are subjects, not speakers, and may be named.
- Make the segment coherent and conversational, without repeating points. Opinions are welcome when clearly framed as opinions, not as sourced facts.
- Each speaker stays in THEIR OWN character. The host carries the room and the guest co-hosts speak as themselves.
- ${grounding}
- You have not heard the recording: never claim to have listened to it or describe how it sounds from personal listening. Written metadata or source descriptions are not audio.
- ${onAirLocationGrounding()}
- Plain spoken words only. Do not write speaker labels such as "Name:" inside text; speaker identity travels separately and each line will use that persona's own TTS voice.
- Everyone speaks ${lang} on air. ${settings.spokenProperNounDirective({ language: lang })}${settings.castHouseRulesBlock()}`;
}
