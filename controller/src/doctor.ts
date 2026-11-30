// Station health assessment behind the admin Doctor panel. Pure data:
// runDoctor() returns a structured report, reviewReport() asks the LLM to read
// it back in plain English. No rendering here.
//
// This module owns the section roster; the checks live in ./doctor/ and are
// re-exported below. The Finding/DoctorReport shape mirrors cli/src/doctor.ts
// (same ok|warn|fail|skip vocabulary), extended with an optional `fix` the panel
// maps to an admin endpoint. Every check reuses a signal the controller already
// computes; nothing here adds probing infrastructure.

import * as settings from './settings.js';
import type { DoctorReport, DoctorSection, Finding, StationSettings } from './doctor/types.js';
import { safe } from './doctor/util.js';
import { rememberReport, syncDismissalsInCache, tallyActiveCounts } from './doctor/cache.js';
import {
  applyDismissals,
  applyDismissalsToSection,
  dismissWarning as persistDismissWarning,
  getDismissedSet,
  restoreAllWarnings as persistRestoreAllWarnings,
  restoreWarning as persistRestoreWarning,
} from './doctor/dismissed.js';
import { checkBroadcast, checkLlm, checkNavidrome, checkTts } from './doctor/checks-services.js';
import { checkCapabilities, checkResources, checkTuning } from './doctor/checks-station.js';
import { checkContent, checkSetup, checkStorage } from './doctor/checks-content.js';

// Re-exported so `import * as doctor from './doctor.js'` reaches everything.
export * from './doctor/types.js';
export * from './doctor/cache.js';
export { listDismissed, warningKey, type DismissedWarning } from './doctor/dismissed.js';
export { clearNavidromeCache, navidromeConnectivity, ollamaModelPlacement } from './doctor/checks-services.js';
export { reviewReport } from './doctor/review.js';

// The section roster, in display order. Each check degrades to a 'skip'/'fail'
// finding via `safe`, so one failing subsystem never blanks the report. Data so
// the batch runner and the streaming generator drive the same list.
const SECTION_CHECKS: Array<{ name: string; run: (s: StationSettings | null) => Promise<Finding[]> }> = [
  { name: 'LLM', run: (s) => checkLlm(s, { candidatePoolMigrated: settings.migratedFromCandidatePool() }) },
  { name: 'Music library', run: () => checkNavidrome() },
  { name: 'Broadcast', run: () => checkBroadcast() },
  { name: 'Voice (TTS)', run: (s) => checkTts(s) },
  { name: 'Capabilities', run: (s) => checkCapabilities(s) },
  { name: 'Content', run: () => checkContent() },
  { name: 'Resources', run: () => checkResources() },
  { name: 'Tuning', run: (s) => checkTuning(s) },
  { name: 'Storage', run: () => checkStorage() },
  { name: 'Setup', run: () => checkSetup() },
];

function loadSettingsSafe(): StationSettings | null {
  try { return settings.get(); } catch { return null; }
}

// Yield each section as its check completes, so the streaming route can flush
// partial results instead of blocking on the whole assessment.
export async function* runDoctorSections(): AsyncGenerator<DoctorSection> {
  const s = loadSettingsSafe();
  const dismissed = await getDismissedSet();
  for (const c of SECTION_CHECKS) {
    yield applyDismissalsToSection({ name: c.name, findings: await safe(() => c.run(s)) }, dismissed);
  }
}

export function tallyCounts(sections: DoctorSection[]): DoctorReport['counts'] {
  return tallyActiveCounts(sections);
}

// The single place a report is minted, so batch, stream and the nightly cron all
// cache the station's last-known health consistently.
export async function finalizeReport(sections: DoctorSection[]): Promise<DoctorReport> {
  const dismissed = await getDismissedSet();
  const projected = applyDismissals(sections, dismissed);
  const report: DoctorReport = { t: new Date().toISOString(), sections: projected, counts: tallyCounts(projected) };
  rememberReport(report);
  return report;
}

export async function runDoctor(): Promise<DoctorReport> {
  const sections: DoctorSection[] = [];
  for await (const sec of runDoctorSections()) sections.push(sec);
  return finalizeReport(sections);
}

export async function dismissWarning(section: string, label: string, detail?: string) {
  await persistDismissWarning(section, label, detail);
  return syncDismissalsInCache(true);
}

export async function restoreWarning(section: string, label: string, detail?: string) {
  await persistRestoreWarning(section, label, detail);
  return syncDismissalsInCache(true);
}

export async function restoreAllWarnings() {
  await persistRestoreAllWarnings();
  return syncDismissalsInCache(true);
}


