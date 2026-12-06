// Operator tokens and pairing (S6, access/tokens.ts).
//
//   GET    /tokens           the tokens and the live code's status (admin)
//   POST   /tokens/pair      make the pairing code for some scopes (password)
//   DELETE /tokens/pair      withdraw it (password)
//   DELETE /tokens/:id       revoke a token (password)
//   GET    /tokens/me        the token in hand: its name and scopes (any token)
//   DELETE /tokens/me        unpair: the token revokes itself (any token)
//   POST   /pair             trade the code for a token (no credential)
//
// Making and revoking tokens takes the admin password itself, never a token,
// even one with `admin`: a token can't make more of itself. POST /pair is open,
// as the console has nothing else yet; its guesses are capped per code (five)
// and per address (ten a minute).

import express from 'express';
import { currentActor } from '../access/actor.js';
import { cancelPairCode, createPairCode, listTokens, pairCodeStatus, redeemPairCode, revokeToken } from '../access/tokens.js';
import { queue } from '../broadcast/queue.js';
import { requireAdmin } from '../middleware/auth.js';
import { clientIp, LIMITER_MAX_KEYS } from '../middleware/ratelimit.js';
import { validateBody } from '../middleware/validate.js';
import { pairBodySchema, pairCodeBodySchema, type PairBody, type PairCodeBody } from '../schemas/access.js';
import { BoundedKeyMap } from '../util/bounded-key-map.js';

export const router = express.Router();

/** Only the admin password, not a token. */
function requirePassword(_req, res, next) {
  if (currentActor()?.kind === 'token') return res.status(403).json({ error: 'only the admin password can manage tokens', code: 'password-only' });
  next();
}

router.get('/tokens', requireAdmin, (_req, res) => {
  res.json({ tokens: listTokens(), pairCode: pairCodeStatus() });
});

router.post('/tokens/pair', requireAdmin, requirePassword, validateBody(pairCodeBodySchema), (req, res) => {
  const { scopes } = req.body as PairCodeBody;
  res.json(createPairCode(scopes));
});

router.delete('/tokens/pair', requireAdmin, requirePassword, (_req, res) => {
  cancelPairCode();
  res.json({ ok: true });
});

router.get('/tokens/me', requireAdmin, (_req, res) => {
  const actor = currentActor();
  if (actor?.kind === 'token') return res.json({ kind: 'token', id: actor.id, name: actor.name, scopes: actor.scopes });
  res.json({ kind: 'admin' });
});

router.delete('/tokens/me', requireAdmin, async (_req, res) => {
  const actor = currentActor();
  if (actor?.kind !== 'token') return res.status(400).json({ error: 'only a token can unpair itself' });
  await revokeToken(actor.id);
  queue.log('scheduler', `"${actor.name}" unpaired itself`);
  res.json({ ok: true });
});

router.delete('/tokens/:id', requireAdmin, requirePassword, async (req, res) => {
  const name = listTokens().find(t => t.id === req.params.id)?.name;
  if (!(await revokeToken(req.params.id))) return res.status(404).json({ error: 'no such token' });
  queue.log('scheduler', `token "${name}" revoked`);
  res.json({ ok: true });
});

const PAIR_TRIES_PER_MINUTE = 10;
const pairTries = new BoundedKeyMap<number[]>({
  maxKeys: LIMITER_MAX_KEYS,
  isLive: (times, now) => times.some(t => now - t < 60_000),
});

/** Test seam. */
export function _resetPairLimitForTests() {
  pairTries.clear();
}

router.post('/pair', validateBody(pairBodySchema), async (req, res) => {
  const now = Date.now();
  const ip = String(clientIp(req));
  const recent = (pairTries.get(ip) ?? []).filter(t => now - t < 60_000);
  if (recent.length >= PAIR_TRIES_PER_MINUTE) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'too many pairing tries, wait a minute', code: 'pair-limited' });
  }
  pairTries.set(ip, [...recent, now], now);
  const { code, name } = req.body as PairBody;
  const result = await redeemPairCode(code, name, now);
  if (result.ok) {
    queue.log('scheduler', `"${result.view.name}" paired (${result.view.scopes.join(', ')})`);
    return res.json({ token: result.token, ...result.view });
  }
  if (result.reason === 'no-code') return res.status(404).json({ error: 'no pairing code is open: make one in the web admin', code: 'no-code' });
  if (result.reason === 'code-burned') return res.status(410).json({ error: 'too many wrong codes: make a new one in the web admin', code: 'code-burned' });
  res.status(401).json({ error: 'that code is not the one the station shows', code: 'wrong-code', triesLeft: result.triesLeft });
});
