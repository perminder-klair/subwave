// An operator on-air write, for the auto-return clock (S19,
// broadcast/auto-return-policy.ts): a press means someone is at the desk, so
// the clock starts again from now.
//
// It goes after requireAdmin, so only an authenticated operator resets it, and
// before validation, so a press the station refuses (a 409 queue edit, a skip
// that missed its target) still counts: the person pressing is there either
// way. Reads never carry it, so a console that only polls never holds the desk.
//
// Every on-air write carries it, in any mode: queue a track, queue a block,
// remove from the queue, skip, say, a segment, a skill, a jingle or effect cart,
// a steer, a show takeover and a mode switch. A new on-air route adds it;
// approving a request (S5) and fade out now (S7) will when they exist. The MCP
// endpoint loops back through these same routes, so its tools count too.
import type { NextFunction } from 'express';
import { queue } from '../broadcast/queue.js';

// Untyped request and response, so a route's own path parameters still infer
// through it (a `Request` here widens every later handler's `req.params`).
export function operatorOnAir(_req: unknown, _res: unknown, next: NextFunction) {
  queue.noteOperatorOnAir();
  next();
}
