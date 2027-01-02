// The admin Dash's saved layout (schemas/dash-layout.ts), in
// state/dash-layout.json. No file is a station that never changed its Dash.
//
// Read from disk on every request and never held in memory: it is asked for
// once per visit to the Dash, and a restored backup then needs no reload.
import express from 'express';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_DIR } from '../config.js';
import { requireAdmin } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { dashLayoutBodySchema, dashLayoutSchema, type DashLayout, type DashLayoutBody } from '../schemas/dash-layout.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import { setAsideUnreadable } from '../util/set-aside.js';

export const router = express.Router();

const FILE = join(STATE_DIR, 'dash-layout.json');

type Stored = { layout: DashLayout | null } | { broken: unknown };

async function readStored(): Promise<Stored> {
  let raw: string;
  try {
    raw = await readFile(FILE, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { layout: null };
    throw err;
  }
  try {
    return { layout: dashLayoutSchema.parse(JSON.parse(raw)) };
  } catch (err) {
    return { broken: err };
  }
}

// One write at a time, so two consoles saving together land in turn.
let writes: Promise<unknown> = Promise.resolve();

/** Null once stored, or the station's own layout when it is no longer `base`.
 *  Compared in the write's own turn, so of two saves from one base one lands. */
function store({ layout, base }: DashLayoutBody): Promise<{ changed: DashLayout | null } | null> {
  const next = writes.then(async () => {
    const now = await readStored();
    // A broken file was answered as no layout, so that is what an edit started from.
    const held = 'broken' in now ? null : now.layout;
    // Both sides went through the schema, so their keys are in one order.
    if (base !== undefined && JSON.stringify(base) !== JSON.stringify(held)) return { changed: held };
    // A file nobody could read is kept beside the new one, never written over.
    if ('broken' in now) await setAsideUnreadable(FILE, '[dash-layout]', now.broken);
    if (layout) await writeFileAtomic(FILE, `${JSON.stringify(layout, null, 2)}\n`);
    else await rm(FILE, { force: true });
    return null;
  });
  writes = next.catch(() => {});
  return next;
}

router.get('/dash/layout', requireAdmin, async (_req, res) => {
  try {
    const stored = await readStored();
    // An unreadable file must not cost the operator the page: the default draws.
    res.json({ layout: 'broken' in stored ? null : stored.layout });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.put('/dash/layout', requireAdmin, validateBody(dashLayoutBodySchema), async (req, res) => {
  const body = req.body as DashLayoutBody;
  try {
    const refused = await store(body);
    if (refused) {
      res.status(409).json({ error: 'the dashboard was changed somewhere else', layout: refused.changed });
      return;
    }
    res.json({ layout: body.layout });
  } catch (err) {
    res.status(500).json({ error: `the layout was not saved: ${(err as Error).message}` });
  }
});
