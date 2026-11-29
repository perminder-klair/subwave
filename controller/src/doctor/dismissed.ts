// Operator-dismissed Doctor warnings (#2406). Persisted as a small list of
// `section::label` keys under STATE_DIR so acknowledged advisories (for example
// a heavy local embedding model running on a dedicated GPU) stop keeping the
// admin health badge permanently yellow.
//
// Only `warn` findings may be dismissed: if a dismissed check later escalates
// to `fail`, it surfaces immediately as an active failure.
//
// Part of the doctor/ split - see ../doctor.ts for the section runner.

import { readFile } from 'node:fs/promises';
import { STATE_DIR } from '../config.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import type { DoctorSection } from './types.js';

const DISMISSED_FILE = `${STATE_DIR}/doctor-dismissed.json`;

let loaded = false;
let dismissedKeys = new Set<string>();

export function warningKey(section: string, label: string): string {
  return `${section}::${label}`;
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const parsed = JSON.parse(await readFile(DISMISSED_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.keys)) {
      dismissedKeys = new Set(
        parsed.keys.filter((k: unknown): k is string => typeof k === 'string' && k.includes('::')),
      );
    }
  } catch { /* no persisted dismissals yet — start empty */ }
}

async function persist(): Promise<void> {
  try {
    await writeFileAtomic(DISMISSED_FILE, JSON.stringify({ keys: [...dismissedKeys].sort() }, null, 2));
  } catch { /* best-effort disk mirror, like doctor/cache.ts */ }
}

export async function getDismissedSet(): Promise<ReadonlySet<string>> {
  await ensureLoaded();
  return new Set(dismissedKeys);
}

export async function listDismissed(): Promise<string[]> {
  await ensureLoaded();
  return [...dismissedKeys].sort();
}

export async function dismissWarning(section: string, label: string): Promise<string[]> {
  await ensureLoaded();
  const key = warningKey(section, label);
  if (!dismissedKeys.has(key)) {
    dismissedKeys.add(key);
    await persist();
  }
  return [...dismissedKeys].sort();
}

export async function restoreWarning(section: string, label: string): Promise<string[]> {
  await ensureLoaded();
  const key = warningKey(section, label);
  if (dismissedKeys.delete(key)) {
    await persist();
  }
  return [...dismissedKeys].sort();
}

export async function restoreAllWarnings(): Promise<string[]> {
  await ensureLoaded();
  if (dismissedKeys.size > 0) {
    dismissedKeys.clear();
    await persist();
  }
  return [];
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
      const isDismissed = f.status === 'warn' && keys.has(warningKey(section.name, f.label));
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
  dismissedKeys = new Set<string>();
}
