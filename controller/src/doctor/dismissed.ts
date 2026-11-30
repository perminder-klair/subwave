// Operator-dismissed Doctor warnings (#2406). Persisted under STATE_DIR so
// acknowledged advisories (for example a heavy local embedding model running on
// a dedicated GPU) stop keeping the admin health badge permanently yellow.
//
// A dismissal names one exact warning: its section, label and detail. Several
// checks share a label across different problems (`show lists` is one finding
// per show and per missing list), and a detail carries the very thing the
// operator acknowledged (the model name, the show, the number). So a new or
// changed warning under the same label is a different warning and shows again;
// dismissing one never silences its neighbours or its successor.
//
// Only `warn` findings may be dismissed: if a dismissed check later escalates
// to `fail`, it surfaces immediately as an active failure.
//
// Entries are never pruned on a run. A warning that clears and later returns
// unchanged (an Ollama model unloaded after keep_alive, then loaded again) is
// the same warning, so it stays dismissed. "Restore all" clears the file.
//
// Part of the doctor/ split - see ../doctor.ts for the section runner.

import { readFile } from 'node:fs/promises';
import { STATE_DIR } from '../config.js';
import { createSerialFileWriter } from '../util/atomic-file.js';
import type { DoctorSection } from './types.js';

const DISMISSED_FILE = `${STATE_DIR}/doctor-dismissed.json`;

// One writer for the file, so two quick dismissals land in order and the later
// snapshot is always the one left on disk.
const writeDismissed = createSerialFileWriter(DISMISSED_FILE);

export interface DismissedWarning {
  section: string;
  label: string;
  detail: string;
}

let loaded = false;
// Keyed by warningKey(); the value keeps the parts for listing and the footer.
let dismissed = new Map<string, DismissedWarning>();

// An unambiguous key: any of the three parts may contain any character.
export function warningKey(section: string, label: string, detail?: string | null): string {
  return JSON.stringify([section, label, detail ?? '']);
}

function entryOf(raw: unknown): DismissedWarning | null {
  if (!raw || typeof raw !== 'object') return null;
  const { section, label, detail } = raw as Record<string, unknown>;
  if (typeof section !== 'string' || !section) return null;
  if (typeof label !== 'string' || !label) return null;
  return { section, label, detail: typeof detail === 'string' ? detail : '' };
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const parsed = JSON.parse(await readFile(DISMISSED_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.entries)) {
      for (const raw of parsed.entries) {
        const e = entryOf(raw);
        if (e) dismissed.set(warningKey(e.section, e.label, e.detail), e);
      }
    }
  } catch { /* no persisted dismissals yet — start empty */ }
}

function sortedEntries(): DismissedWarning[] {
  return [...dismissed.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, e]) => e);
}

async function persist(): Promise<void> {
  try {
    await writeDismissed(JSON.stringify({ entries: sortedEntries() }, null, 2));
  } catch { /* best-effort disk mirror, like doctor/cache.ts */ }
}

export async function getDismissedSet(): Promise<ReadonlySet<string>> {
  await ensureLoaded();
  return new Set(dismissed.keys());
}

export async function listDismissed(): Promise<DismissedWarning[]> {
  await ensureLoaded();
  return sortedEntries();
}

export async function dismissWarning(section: string, label: string, detail?: string | null): Promise<void> {
  await ensureLoaded();
  const key = warningKey(section, label, detail);
  if (dismissed.has(key)) return;
  dismissed.set(key, { section, label, detail: detail ?? '' });
  await persist();
}

export async function restoreWarning(section: string, label: string, detail?: string | null): Promise<void> {
  await ensureLoaded();
  if (dismissed.delete(warningKey(section, label, detail))) await persist();
}

export async function restoreAllWarnings(): Promise<void> {
  await ensureLoaded();
  if (dismissed.size === 0) return;
  dismissed.clear();
  await persist();
}

// Pure projection: stamp `dismissed: true` on matching `warn` findings and
// strip it everywhere else so `fail`/`ok`/`skip` can never be silenced.
export function applyDismissalsToSection(
  section: DoctorSection,
  keys: ReadonlySet<string>,
): DoctorSection {
  return {
    ...section,
    findings: section.findings.map((f) => {
      const isDismissed = f.status === 'warn' && keys.has(warningKey(section.name, f.label, f.detail));
      if (isDismissed) return { ...f, dismissed: true };
      if ('dismissed' in f) {
        const rest = { ...f };
        delete rest.dismissed;
        return rest;
      }
      return f;
    }),
  };
}

export function applyDismissals(
  sections: DoctorSection[],
  keys: ReadonlySet<string>,
): DoctorSection[] {
  return sections.map((sec) => applyDismissalsToSection(sec, keys));
}

// Reset in-memory state between isolated test runs.
export function resetDismissedCache(): void {
  loaded = false;
  dismissed = new Map<string, DismissedWarning>();
}
