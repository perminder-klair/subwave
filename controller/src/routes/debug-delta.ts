// GET /debug answered section by section. The page polls every 2 s and most of
// the snapshot (the LLM ring, the Navidrome calls, the session) is the same as
// last time, so a caller that names what it holds (`?have=`) gets only the rest.
//
// A tag is a digest of the section's own JSON, never a revision counter: a
// controller restart, a station switch or a second tab cannot make a stale
// section look current. Without `have` the answer is the whole snapshot, as before.

import { createHash } from 'node:crypto';

export interface SealedSection { name: string; json: string; tag: string }

/** Serialise once per snapshot; every caller inside the cache window shares it. */
export function sealSections(snapshot: Record<string, unknown>): SealedSection[] {
  const sealed: SealedSection[] = [];
  for (const [name, value] of Object.entries(snapshot)) {
    const json = JSON.stringify(value);
    if (json === undefined) continue;
    sealed.push({ name, json, tag: createHash('sha1').update(json).digest('base64url').slice(0, 12) });
  }
  return sealed;
}

/** `name.tag,name.tag`. Null when absent, which asks for the whole snapshot;
 *  empty means "I hold nothing", and is answered with tags. */
export function parseHave(value: unknown): Map<string, string> | null {
  if (typeof value !== 'string') return null;
  const have = new Map<string, string>();
  for (const entry of value.split(',')) {
    const dot = entry.lastIndexOf('.');
    if (dot > 0) have.set(entry.slice(0, dot), entry.slice(dot + 1));
  }
  return have;
}

/** The JSON body: every section, or the ones `have` lacks plus `tags` naming them all. */
export function debugBody(sections: SealedSection[], have: Map<string, string> | null): string {
  const sent = have ? sections.filter(s => have.get(s.name) !== s.tag) : sections;
  const fields = sent.map(s => `${JSON.stringify(s.name)}:${s.json}`);
  if (have) fields.push(`"tags":${JSON.stringify(Object.fromEntries(sections.map(s => [s.name, s.tag])))}`);
  return `{${fields.join(',')}}`;
}
