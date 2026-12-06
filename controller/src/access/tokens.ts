// Operator tokens and pairing codes (S6, getsubwave/subwave-pro#80).
//
// A token is `swt_<id>_<secret>`. Only a SHA-256 of the secret is stored, in
// `state/tokens.json`, beside the token's name, scopes and dates, so the file
// lets nobody in. A token is revoked by deleting its row; there is no undo.
//
// Pairing: the admin makes a code in the web admin (POST /tokens/pair) for the
// scopes the new token gets. One code is live at a time: making another
// replaces it. A console trades it for a token (POST /pair) once, within five
// minutes, naming itself. Five wrong codes burn the live one, so a guesser
// gets at most five tries in a million per code the admin makes; a code is a
// number nobody can guess while none is live (a guess then is refused without
// counting, since there is nothing to find).

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from '../config.js';
import { PAIR_CODE_LENGTH, TOKEN_SCOPES, type TokenScope, type TokenView, type TokensRead } from '../schemas/access.js';
import { writeFileAtomic } from '../util/atomic-file.js';

export const TOKENS_FILE = join(STATE_DIR, 'tokens.json');
const PAIR_CODE_MS = 5 * 60 * 1000;
const PAIR_CODE_TRIES = 5;
/** A token's last use is written at most this often, not on every poll. */
const LAST_USED_WRITE_MS = 60 * 1000;

interface StoredToken {
  id: string;
  name: string;
  scopes: TokenScope[];
  hash: string;
  createdAt: string;
  lastUsedAt: string | null;
}

let tokens: StoredToken[] | null = null;
let pairCode: { code: string; scopes: TokenScope[]; expiresAt: number; tries: number } | null = null;
const lastWritten = new Map<string, number>();

function load(): StoredToken[] {
  if (tokens) return tokens;
  try {
    const raw = JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));
    tokens = (Array.isArray(raw?.tokens) ? raw.tokens : []).filter((t: StoredToken) =>
      typeof t?.id === 'string' && typeof t.hash === 'string' && typeof t.name === 'string' && Array.isArray(t.scopes))
      .map((t: StoredToken) => ({ ...t, scopes: t.scopes.filter(s => (TOKEN_SCOPES as readonly string[]).includes(s)) }));
  } catch {
    tokens = [];
  }
  return tokens!;
}

// Saves run one after another, each writing the list as it stands when its turn
// comes. Two in flight at once can rename out of order, so a last-used save
// begun before a revoke could land after it and put the revoked row back on
// disk, alive again at the next restart.
let saving: Promise<void> = Promise.resolve();

function save(): Promise<void> {
  const next = saving.then(() => writeFileAtomic(TOKENS_FILE, JSON.stringify({ tokens: load() }, null, 2)));
  saving = next.catch(() => {});
  return next;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const view = ({ id, name, scopes, createdAt, lastUsedAt }: StoredToken): TokenView => ({ id, name, scopes, createdAt, lastUsedAt });

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) {
    timingSafeEqual(x, x);
    return false;
  }
  return timingSafeEqual(x, y);
}

/** Test seam: forget what is held in memory (the file stays). */
export function _resetTokensForTests() {
  tokens = null;
  pairCode = null;
  lastWritten.clear();
}

export function listTokens(): TokenView[] {
  return load().map(view);
}

/** The token a `swt_…` string names, when its secret matches; else null. */
export function verifyToken(presented: string): TokenView | null {
  const m = /^swt_([0-9a-f]{16})_([A-Za-z0-9_-]{32})$/.exec(presented);
  if (!m) return null;
  const row = load().find(t => t.id === m[1]);
  const hash = sha256(m[2]);
  // Compared even with no row, so a miss takes as long as a wrong secret.
  if (!sameText(row?.hash ?? '0'.repeat(64), hash) || !row) return null;
  const now = Date.now();
  if (now - (lastWritten.get(row.id) ?? 0) > LAST_USED_WRITE_MS) {
    lastWritten.set(row.id, now);
    row.lastUsedAt = new Date(now).toISOString();
    void save().catch(() => {});
  }
  return view(row);
}

/** Revokes a token: its row goes, and the next request it makes is a 401. */
export async function revokeToken(id: string): Promise<boolean> {
  const list = load();
  const at = list.findIndex(t => t.id === id);
  if (at < 0) return false;
  list.splice(at, 1);
  lastWritten.delete(id);
  await save();
  return true;
}

/** Makes the live pairing code, replacing any other. */
export function createPairCode(scopes: readonly TokenScope[], now = Date.now()) {
  const code = String(randomInt(0, 10 ** PAIR_CODE_LENGTH)).padStart(PAIR_CODE_LENGTH, '0');
  pairCode = { code, scopes: [...new Set(scopes)], expiresAt: now + PAIR_CODE_MS, tries: 0 };
  return { code, scopes: pairCode.scopes, expiresAt: new Date(pairCode.expiresAt).toISOString() };
}

/** The live code's scopes and expiry, never the code itself; null when none. */
export function pairCodeStatus(now = Date.now()): TokensRead['pairCode'] {
  if (!pairCode || pairCode.expiresAt <= now) return null;
  return { scopes: pairCode.scopes, expiresAt: new Date(pairCode.expiresAt).toISOString(), triesLeft: PAIR_CODE_TRIES - pairCode.tries };
}

export function cancelPairCode() {
  pairCode = null;
}

export type PairRefusal = 'no-code' | 'wrong-code' | 'code-burned';

/** Trades the live code for a new token named `name`. The secret is in the
 *  answer once and never again. */
export async function redeemPairCode(code: string, name: string, now = Date.now()): Promise<
  | { ok: true; token: string; view: TokenView }
  | { ok: false; reason: PairRefusal; triesLeft?: number }
> {
  if (!pairCode || pairCode.expiresAt <= now) {
    pairCode = null;
    return { ok: false, reason: 'no-code' };
  }
  if (!sameText(pairCode.code, code)) {
    pairCode.tries++;
    const triesLeft = PAIR_CODE_TRIES - pairCode.tries;
    if (triesLeft <= 0) {
      pairCode = null;
      return { ok: false, reason: 'code-burned' };
    }
    return { ok: false, reason: 'wrong-code', triesLeft };
  }
  const scopes = pairCode.scopes;
  pairCode = null;
  const id = randomBytes(8).toString('hex');
  const secret = randomBytes(24).toString('base64url');
  const row: StoredToken = { id, name, scopes, hash: sha256(secret), createdAt: new Date(now).toISOString(), lastUsedAt: null };
  const list = load();
  list.push(row);
  try {
    await save();
  } catch (err) {
    // The secret never reaches the device, so a row kept now would be a paired
    // device that can never sign in.
    const at = list.indexOf(row);
    if (at >= 0) list.splice(at, 1);
    throw err;
  }
  return { ok: true, token: `swt_${id}_${secret}`, view: view(row) };
}
