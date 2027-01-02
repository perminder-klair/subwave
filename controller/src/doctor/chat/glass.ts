// Reads the signals glass-policy.ts decides on. Every read is one the station
// already keeps: opening the admin runs no check and asks no model.

import { budgetStatus } from '../../broadcast/dj-budget.js';
import { currentStarve } from '../../broadcast/music-starve.js';
import * as doctor from '../../doctor.js';
import { holdsSnapshot } from '../../llm/log.js';
import { libraryFileWatch } from '../../music/library-file-watch.js';
import type { DoctorGlassNote } from '../../schemas/doctor-chat.js';
import { glassNote } from './glass-policy.js';

export async function currentGlassNote(now = Date.now()): Promise<DoctorGlassNote | null> {
  const { report } = await doctor.lastRun();
  return glassNote({
    now,
    starve: currentStarve(now),
    libraryLostAt: libraryFileWatch.status().alarm?.since ?? null,
    holds: holdsSnapshot(now),
    budget: { mode: budgetStatus().mode, day: new Date(now).toISOString().slice(0, 10) },
    report: report ? { t: report.t, fail: report.counts.fail } : null,
  });
}
