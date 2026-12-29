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

function store(layout: DashLayout | null): Promise<void> {
  const next = writes.then(async () => {
    // A file nobody could read is kept beside the new one, never written over.
    const now = await readStored();
    if ('broken' in now) await setAsideUnreadable(FILE, '[dash-layout]', now.broken);
    if (layout) await writeFileAtomic(FILE, `${JSON.stringify(layout, null, 2)}\n`);
    else await rm(FILE, { force: true });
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
  const { layout } = req.body as DashLayoutBody;
  try {
    await store(layout);
    res.json({ layout });
  } catch (err) {
    res.status(500).json({ error: `the layout was not saved: ${(err as Error).message}` });
  }
});
