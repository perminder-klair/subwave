// Operator tokens (S6, getsubwave/subwave-pro#80, perminder-klair/subwave#1901):
// a console pairs once with a code the admin makes in the web admin, then holds
// a named, revocable token instead of the admin password. Each token carries
// scopes, and every admin route needs one of them (access/scope-policy.ts).
//
// Zod only: this file is mirrored into the admin bundle.
import { z } from 'zod';

/** What a token may do. `read`: every admin read but the sensitive ones.
 *  `air`: what goes on or comes off air (queue, say, drops, segments, skills,
 *  jingles, effects, skip, fade, the mode). `shows`: takeovers and the
 *  schedule. `stream`: the mixer and the streams. `mic`: the live mic,
 *  reserved. `admin`: everything, tokens included. */
export const TOKEN_SCOPES = ['read', 'air', 'shows', 'stream', 'mic', 'admin'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** A pairing code: six digits, once, for five minutes. */
export const PAIR_CODE_LENGTH = 6;

/** POST /tokens/pair: the admin makes a code for these scopes. */
export const pairCodeBodySchema = z.object({
  scopes: z.array(z.enum(TOKEN_SCOPES, { error: 'unknown scope' })).min(1, 'choose at least one scope').max(TOKEN_SCOPES.length),
});
export type PairCodeBody = z.infer<typeof pairCodeBodySchema>;

/** POST /pair: a console trades the code for its token, naming itself. */
export const pairBodySchema = z.object({
  code: z.string().trim().regex(new RegExp(`^\\d{${PAIR_CODE_LENGTH}}$`), `the code is ${PAIR_CODE_LENGTH} digits`),
  name: z.string().trim().min(1, 'name this device').max(60, 'at most 60 characters'),
});
export type PairBody = z.infer<typeof pairBodySchema>;

/** A token as every read shows it: never its secret or hash. */
export interface TokenView {
  id: string;
  name: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /tokens: the paired tokens and the live code's status (never the code). */
export interface TokensRead {
  tokens: TokenView[];
  pairCode: { scopes: TokenScope[]; expiresAt: string; triesLeft: number } | null;
}
