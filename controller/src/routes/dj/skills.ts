// The admin Skills page's routes: list, edit, create, install, import, trust,
// assign and delete a skill, and its autonomous on/off switch. Running one on
// air is POST /dj/skill in ./on-air.ts.

import express from 'express';
import cron from 'node-cron';
import AdmZip from 'adm-zip';
import { requireAdmin } from '../../middleware/auth.js';
import { currentActor } from '../../access/actor.js';
import { zipUpload } from '../../middleware/upload.js';
import { queue } from '../../broadcast/queue.js';
import * as dj from '../../llm/dj.js';
import * as settings from '../../settings.js';
import { syncSkillCrons } from '../../broadcast/scheduler.js';
import { skillCatalog, effectiveContextFields } from '../../skills/_agent.js';
import {
  loadSkills,
  loadedCapabilities,
  parseFrontmatter,
  parseTags,
  SEEDED_KINDS,
  RESERVED_KINDS,
  SLUG_RE,
  readTemplate,
  listCommunitySkills,
  readCommunitySkill,
} from '../../skills/loader.js';
import { skillNotebookStatus, resetSkillNotebook } from '../../skills/notebook.js';
import { notebookResetSchema } from '../../skills/notebook-schema.js';
import { communitySkillConfig } from '../../community/registry.js';
import { skillFieldsFrom, type SkillFileParsed, type SkillVoiceSlot } from '../../schemas/skill.js';
import { builtinSkillFileBodySchema, customSkillFileBodySchema, normalizeSkillVoice, skillCreateBodySchema } from '../../schemas/skill-server.js';
import { validateBody } from '../../middleware/validate.js';
import { firstMessage } from '../../util/zod-error.js';
import { writeSkillFile, msToCooldownStr, resetBuiltinSkill } from '../../skills/scaffold.js';
import {
  SKILL_BUNDLE_MAX_BYTES,
  SKILL_BUNDLE_MAX_ENTRIES,
  discardPendingTool,
  hasPendingTool,
  quarantineTool,
  readPendingTool,
  trustPendingTool,
  withSkillName,
} from '../../skills/install.js';
import { isSafeZipEntry, readZipEntryCapped } from '../../util/zip-entry.js';
import { coerceConfigValues, readConfigValues, type SkillConfigField } from '../../skills/config-fields.js';
import { readFile, rm, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { STATE_DIR } from '../../config.js';

export const router = express.Router();

// Structurally the SkillFileFields writeSkillFile (skills/scaffold.ts) consumes.
interface SkillFields {
  kind: string;
  label?: string;
  cooldown?: string;
  cron?: string;
  cronOnly?: boolean;
  contextFields?: string[];
  window?: 'any' | 'commute';
  requiresKey?: string;
  config?: Record<string, string | number>;
  configKeys?: string[];
  tags?: string[];
  brief?: string;
  voice?: SkillVoiceSlot | null;
}

// Read off the LOADED capability, never off the kind string: hardcoding the kind
// made a renamed copy of News lose its feed field (#1300).
function declaredConfigFields(kind: string): SkillConfigField[] {
  const cap = loadedCapabilities().find(c => c.kind === kind);
  return (cap?.configFields as SkillConfigField[] | undefined) || [];
}

// Fallback source of knob values when the state SKILL.md can't be read.
function loadedConfig(kind: string): Record<string, string> | null {
  const cap = loadedCapabilities().find(c => c.kind === kind);
  return (cap?.config as Record<string, string> | undefined) || null;
}

// Knob values to persist plus the key list writeSkillFile is authoritative for.
// Prefers `config`, then top-level keys (pre-#1300 shape), then what's on disk:
// writeSkillFile rewrites the whole SKILL.md, so a line not emitted is deleted.
// Throws on an invalid value; callers turn that into a 400.
function resolveConfig(kind: string, body: any): { config: Record<string, string | number>; configKeys: string[] } {
  const fields = declaredConfigFields(kind);
  const configKeys = fields.map(f => f.key);
  if (!fields.length) return { config: {}, configKeys };
  if (body?.config !== undefined) return { config: coerceConfigValues(fields, body.config), configKeys };
  if (fields.some(f => body?.[f.key] !== undefined)) return { config: coerceConfigValues(fields, body), configKeys };
  return { config: readConfigValues(fields, loadedConfig(kind)), configKeys };
}

router.get('/dj/skills', requireAdmin, (req, res) => {
  res.json({ skills: skillCatalog() });
});

// Reload skills from state/skills without a controller restart.
router.post('/dj/skills/rescan', requireAdmin, async (req, res) => {
  try {
    const caps = await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] rescanned — ${caps.length} skill(s) loaded`);
    res.json({ skills: skillCatalog(), custom: caps.filter((c) => !c.seeded).length });
  } catch (err) {
    queue.log('error', `/dj/skills/rescan failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Browse-only catalog shipped in the image; nothing airs until installed.
router.get('/dj/skills/community', requireAdmin, async (req, res) => {
  try {
    const catalog = await listCommunitySkills();
    const annotated = await Promise.all(catalog.map(async (c) => ({
      ...c,
      installed: await skillFileExists(c.slug),
      reserved: RESERVED_KINDS.has(c.slug),
    })));
    res.json({ community: annotated });
  } catch (err) {
    queue.log('error', `/dj/skills/community failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Install a catalog skill as an ordinary custom skill. Arrives DISABLED (loader
// posture). Rejects reserved names and re-installs (409).
router.post('/dj/skills/community/:slug/install', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  if (!SLUG_RE.test(slug)) {
    return res.status(400).json({ error: `invalid skill name: ${slug}` });
  }
  if (RESERVED_KINDS.has(slug)) {
    return res.status(400).json({ error: `"${slug}" is reserved — it shadows a built-in capability and can't be installed` });
  }
  if (await skillFileExists(slug)) {
    return res.status(409).json({ error: `a skill named "${slug}" is already installed` });
  }

  const cs = await readCommunitySkill(slug);
  if (!cs) {
    return res.status(404).json({ error: `no such community skill: ${slug}` });
  }

  let fields: SkillFields;
  try {
    // Same builder as create/edit, so a bad catalog entry fails here rather than
    // writing a skill the loader would later reject.
    fields = buildCustomSkillFields(slug, {
      brief: cs.brief,
      label: cs.label,
      cooldown: cs.cooldown,
      context: cs.context,
      window: cs.window,
      // cron/cronOnly must stay in this allowlist: the zip-import path writes
      // SKILL.md verbatim, so omitting them makes the two install routes differ.
      cron: cs.cron,
      cronOnly: cs.cronOnly,
      cohosts: cs.cohosts,
    });
  } catch (err) {
    return res.status(400).json({ error: `community skill "${slug}" is malformed: ${err.message}` });
  }
  if (rejectInvalidCron(res, fields)) return;

  try {
    // A catalog feed is written as the skill's own knob, so a code-free catalog
    // skill installs with a data tool rather than a brief alone.
    await writeSkillFile({ ...fields, ...communitySkillConfig(cs) });
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] community "${slug}" installed via admin UI (disabled)`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `POST /dj/skills/community/${slug}/install failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Notebook state is operator-only; skill exports contain no airing memory.
router.get('/dj/skills/:slug/notebook', requireAdmin, (req, res) => {
  if (!loadedCapabilities().some(cap => cap.skill === req.params.slug)) return res.status(404).json({ error: 'no such skill' });
  try { res.json(skillNotebookStatus(req.params.slug)); }
  catch (error) { res.status(409).json({ error: (error as Error).message }); }
});
router.post('/dj/skills/:slug/notebook/reset', requireAdmin, (req, res) => {
  if (!loadedCapabilities().some(cap => cap.skill === req.params.slug)) return res.status(404).json({ error: 'no such skill' });
  const parsed = notebookResetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: firstMessage(parsed.error) });
  try { res.json({ notebook: resetSkillNotebook(req.params.slug, parsed.data.expectedRevision, parsed.data.expectedOccurrenceId, parsed.data.discardCorrupt) }); }
  catch (error) { res.status(409).json({ error: (error as Error).message }); }
});

// Download a skill as a .zip (SKILL.md + tool.mjs), files at the archive root.
// Auth-gated, so the browser fetches via adminFetch → blob, not a plain <a>.
router.get('/dj/skills/:slug/export', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: `invalid skill name: ${slug}` });
  if (!(await skillFileExists(slug))) return res.status(404).json({ error: `no such skill: ${slug}` });
  try {
    const dir = join(SKILLS_DIR, slug);
    const zip = new AdmZip();
    zip.addLocalFile(join(dir, 'SKILL.md'));           // -> SKILL.md at root
    if (await skillHasTool(slug)) zip.addLocalFile(join(dir, 'tool.mjs'));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-skill.zip"`);
    res.send(zip.toBuffer());
  } catch (err) {
    queue.log('error', `GET /dj/skills/${slug}/export failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Install a skill from an uploaded .zip. Slug comes from SKILL.md `name:`, not
// the zip filename. Only SKILL.md + tool.mjs are extracted, zip-slip checked and
// size/entry capped; the skill arrives DISABLED. A tool.mjs is written as
// tool.mjs.pending — the loader never imports that name, so no code from the
// bundle runs until the operator reads it and trusts it (POST …/tool/trust).
router.post('/dj/skills/import', requireAdmin, zipUpload('file'), async (req, res) => {
  const file = (req as { file?: { buffer?: Buffer } }).file;
  if (!file?.buffer?.length) return res.status(400).json({ error: 'expected a .zip file in the "file" field' });

  let zip: AdmZip;
  try { zip = new AdmZip(file.buffer); } catch { return res.status(400).json({ error: 'not a valid zip file' }); }

  const entries = zip.getEntries();
  if (entries.length > SKILL_BUNDLE_MAX_ENTRIES) return res.status(400).json({ error: 'zip has too many files for a skill bundle' });
  // Zip-bomb guard: reject if the uncompressed total is implausible for a skill.
  const totalRaw = entries.reduce((n, e) => n + (e.header?.size || 0), 0);
  if (totalRaw > SKILL_BUNDLE_MAX_BYTES) return res.status(400).json({ error: 'skill bundle is too large uncompressed' });

  // Accept only SKILL.md + tool.mjs (by basename), anywhere safe in the archive.
  let skillMdEntry: AdmZip.IZipEntry | null = null;
  let toolEntry: AdmZip.IZipEntry | null = null;
  for (const e of entries) {
    if (e.isDirectory) continue;
    if (!isSafeZipEntry(e.entryName)) return res.status(400).json({ error: `unsafe path in zip: ${e.entryName}` });
    const base = e.entryName.replace(/\\/g, '/').split('/').pop();
    if (base === 'SKILL.md' && !skillMdEntry) skillMdEntry = e;
    else if (base === 'tool.mjs' && !toolEntry) toolEntry = e;
  }
  if (!skillMdEntry) return res.status(400).json({ error: 'zip has no SKILL.md — not a skill bundle' });

  const skillMdData = readZipEntryCapped(skillMdEntry, SKILL_BUNDLE_MAX_BYTES);
  const toolData = toolEntry ? readZipEntryCapped(toolEntry, SKILL_BUNDLE_MAX_BYTES) : null;
  if (!skillMdData || (toolEntry && !toolData)) return res.status(400).json({ error: 'skill bundle is too large uncompressed' });
  const { data, body } = parseFrontmatter(skillMdData.toString('utf8'));
  const slug = (data.name || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'SKILL.md has no valid "name:" — cannot determine the skill slug' });
  if (RESERVED_KINDS.has(slug)) return res.status(400).json({ error: `"${slug}" is reserved — it shadows a built-in capability` });
  if (!body.trim()) return res.status(400).json({ error: 'SKILL.md has an empty brief' });
  // The loader takes the kind from `name:` and refuses anything but a lowercase
  // slug, so the file has to say what the folder says or the skill never loads.
  const skillMd = withSkillName(skillMdData.toString('utf8'), slug);
  if (skillMd == null) return res.status(400).json({ error: `SKILL.md "name:" must be a lowercase slug such as "${slug}"` });
  if (await skillFileExists(slug)) return res.status(409).json({ error: `a skill named "${slug}" is already installed` });

  const dir = join(SKILLS_DIR, slug);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), skillMd, 'utf8');
    const hasTool = !!toolData;
    if (toolData) await quarantineTool(slug, toolData);
    await loadSkills();
    // Answering "Imported" for a folder the loader refused leaves a skill that
    // never appears and a name that 409s on every retry.
    if (!loadedCapabilities().some(c => c.kind === slug)) {
      await rm(dir, { recursive: true, force: true });
      await loadSkills();
      return res.status(400).json({ error: `"${slug}" could not be loaded — check the station log for why` });
    }
    syncSkillCrons();
    queue.log('scheduler', `[skills] imported "${slug}" from zip${hasTool ? ' (tool.mjs held for review)' : ''} via admin UI (disabled)`);
    res.json({ skills: skillCatalog(), slug, hasTool, toolPending: hasTool });
  } catch (err) {
    queue.log('error', `POST /dj/skills/import failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// The quarantined tool.mjs of an imported/restored skill, as text, so the
// operator can read it before trusting it. `sha256` goes back with the trust.
router.get('/dj/skills/:slug/tool/pending', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: `invalid skill name: ${slug}` });
  try {
    const pending = await readPendingTool(slug);
    if (!pending) return res.status(404).json({ error: `"${slug}" has no tool.mjs awaiting review` });
    res.json({ slug, ...pending });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Trust the reviewed code: rename tool.mjs.pending → tool.mjs and reload. The
// first moment any of it runs. Refused when the file is no longer the one the
// operator was shown. The admin password only, never a token, even one with
// `admin`: the code runs in this process, which holds the password itself.
router.post('/dj/skills/:slug/tool/trust', requireAdmin, async (req, res) => {
  if (currentActor()?.kind === 'token') {
    return res.status(403).json({ error: "only the admin password can trust a skill's code", code: 'password-only' });
  }
  const slug = req.params.slug;
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: `invalid skill name: ${slug}` });
  const digest = typeof req.body?.sha256 === 'string' ? req.body.sha256.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    return res.status(400).json({ error: 'sha256 of the reviewed tool.mjs is required — read it first (GET …/tool/pending)' });
  }
  try {
    const outcome = await trustPendingTool(slug, digest);
    if (outcome === 'missing') return res.status(404).json({ error: `"${slug}" has no tool.mjs awaiting review` });
    if (outcome === 'changed') return res.status(409).json({ error: 'the pending tool.mjs changed since you read it — review it again' });
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] "${slug}" tool.mjs trusted via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `POST /dj/skills/${slug}/tool/trust failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Throw the quarantined code away without ever loading it.
router.delete('/dj/skills/:slug/tool/pending', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: `invalid skill name: ${slug}` });
  try {
    if (!(await discardPendingTool(slug))) return res.status(404).json({ error: `"${slug}" has no tool.mjs awaiting review` });
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] "${slug}" pending tool.mjs discarded via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `DELETE /dj/skills/${slug}/tool/pending failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Custom skills live at state/skills/<slug>/SKILL.md (prompt-only). Validation
// reuses SLUG_RE / RESERVED_KINDS / dj.CONTEXT_FIELDS so it can't drift from the
// loader. writeSkillFile never touches a sibling tool.mjs.
const SKILLS_DIR = resolve(STATE_DIR, 'skills');

async function skillFileExists(slug: string): Promise<boolean> {
  try { await stat(join(SKILLS_DIR, slug, 'SKILL.md')); return true; } catch { return false; }
}

// A tool.mjs beside SKILL.md is edited on disk, not through this form.
async function skillHasTool(slug: string): Promise<boolean> {
  try { await stat(join(SKILLS_DIR, slug, 'tool.mjs')); return true; } catch { return false; }
}

// Adapter over the shared skill schema: throws Error(message) on the first
// invalid field, which callers map to a 400. The slug is immutable identity.
function buildCustomSkillFields(slug: string, b: unknown): SkillFields {
  const parsed = customSkillFileBodySchema.safeParse(b);
  if (!parsed.success) throw new Error(firstMessage(parsed.error));
  return skillFieldsFrom(slug, parsed.data);
}

// SKILL_CRON_RE (schemas/skill.ts) can only count fields, so the range rules are
// node-cron's to answer and only this layer can ask. A form submit REFUSES an
// unregisterable expression; a hand-edited SKILL.md is saved-and-skipped instead.
// Returns true (and the 400) when it fires.
function rejectInvalidCron(res: express.Response, fields: SkillFields): boolean {
  const expr = fields.cron;
  if (!expr || cron.validate(expr)) return false;
  const error = `"${expr}" is not a cron expression node-cron can run — check each field's range`;
  res.status(400).json({ error, fieldErrors: { cron: error } });
  return true;
}

// Read a skill's SKILL.md to prefill the admin edit form. Built-ins fall back to
// live defaults when unscaffolded; unknown custom slugs 404.
router.get('/dj/skills/:kind/file', requireAdmin, async (req, res) => {
  const kind = req.params.kind;
  const cat = skillCatalog().find(s => s.kind === kind);
  // Knobs the skill declares for itself, so a renamed copy keeps them (#1300).
  const configFields = declaredConfigFields(kind);

  if (SEEDED_KINDS.has(kind)) {
    // Read from the TEMPLATE, not the live state copy, so "Reset to default"
    // shows the as-shipped brief. Knob values stay out: the reset is server-side.
    const tpl = await readTemplate(kind);
    const defaults = tpl ? {
      label: tpl.data.label || kind,
      cooldown: tpl.data.cooldown || '60m',
      context: (effectiveContextFields({ contextFields: tpl.data.context ?? tpl.data.contextFields }) || []).join(', '),
      cohosts: String(tpl.data.cohosts).trim().toLowerCase() === 'true',
      tags: parseTags(tpl.data.tags),
      brief: tpl.body || '',
    } : null;

    const file = join(SKILLS_DIR, kind, 'SKILL.md');
    try {
      const raw = await readFile(file, 'utf8');
      const { data, body } = parseFrontmatter(raw);
      return res.json({
        kind,
        custom: false,
        exists: true,
        label: data.label || cat?.label || kind,
        cooldown: data.cooldown || msToCooldownStr(cat?.cooldownMs || 0),
        // Prefer the file's own context list; fall back to the effective set (#471).
        context: (data.context ?? data.contextFields)?.trim() || (cat?.contextFields || []).join(', '),
        knownContextFields: [...dj.CONTEXT_FIELDS],
        cron: data.cron?.trim() || null,
        // Only reachable from a hand-edited SKILL.md; the editor is where it is
        // fixable, so it has to be surfaced there.
        cronInvalid: !!data.cron?.trim() && !cron.validate(data.cron.trim()),
        cronOnly: String(data.cronOnly).trim().toLowerCase() === 'true',
        cohosts: String(data.cohosts).trim().toLowerCase() === 'true',
        voice: normalizeSkillVoice(data as Record<string, unknown>),
        configFields,
        config: readConfigValues(configFields, data),
        tags: parseTags(data.tags),
        brief: body || cat?.description || '',
        hasTool: await skillHasTool(kind),
        toolPending: await hasPendingTool(kind),
        defaults,
      });
    } catch {
      // No file yet: hand back live built-in defaults so the form prefills.
      return res.json({
        kind,
        custom: false,
        exists: false,
        label: cat?.label || kind,
        cooldown: msToCooldownStr(cat?.cooldownMs || 0),
        context: (cat?.contextFields || []).join(', '),
        cohosts: !!cat?.cohosts,
        voice: null,
        knownContextFields: [...dj.CONTEXT_FIELDS],
        configFields,
        config: readConfigValues(configFields, loadedConfig(kind)),
        tags: cat?.tags || [],
        brief: cat?.description || '',
        hasTool: await skillHasTool(kind),
        toolPending: await hasPendingTool(kind),
        defaults,
      });
    }
  }

  // Custom skill — prefill the edit form from its SKILL.md.
  if (!SLUG_RE.test(kind)) {
    return res.status(400).json({ error: `invalid skill name: ${kind}` });
  }
  try {
    const raw = await readFile(join(SKILLS_DIR, kind, 'SKILL.md'), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    res.json({
      kind,
      custom: true,
      exists: true,
      configFields,
      config: readConfigValues(configFields, data),
      label: data.label || cat?.label || kind,
      cooldown: data.cooldown || (cat?.cooldownMs ? msToCooldownStr(cat.cooldownMs) : ''),
      context: (data.context ?? data.contextFields)?.trim() || (cat?.contextFields || []).join(', '),
      knownContextFields: [...dj.CONTEXT_FIELDS],
      window: data.window === 'commute' ? 'commute' : 'any',
      requiresKey: data.requiresKey || '',
      cron: data.cron?.trim() || null,
      cronInvalid: !!data.cron?.trim() && !cron.validate(data.cron.trim()),
      cronOnly: String(data.cronOnly).trim().toLowerCase() === 'true',
      cohosts: String(data.cohosts).trim().toLowerCase() === 'true',
      voice: normalizeSkillVoice(data as Record<string, unknown>),
      tags: parseTags(data.tags),
      hasTool: await skillHasTool(kind),
      toolPending: await hasPendingTool(kind),
      brief: body || '',
    });
  } catch {
    res.status(404).json({ error: `no such skill: ${kind}` });
  }
});

// Create a custom prompt-only skill; it arrives DISABLED (loader posture). Shape
// is validated by the shared schema; the two rules left here are answers about
// the live install, and both name a FIELD so the operator can retype the slug.
router.post('/dj/skills', requireAdmin, validateBody(skillCreateBodySchema), async (req, res) => {
  const { name, ...rest } = req.body as { name: string } & SkillFileParsed;
  if (RESERVED_KINDS.has(name)) {
    return res.status(400).json({
      error: `"${name}" is reserved — it shadows a built-in capability, pick another name`,
      fieldErrors: { name: `"${name}" is reserved — it shadows a built-in capability, pick another name` },
    });
  }
  if (await skillFileExists(name)) {
    return res.status(409).json({
      error: `a skill named "${name}" already exists`,
      fieldErrors: { name: `a skill named "${name}" already exists` },
    });
  }

  const fields: SkillFields = skillFieldsFrom(name, rest);
  if (rejectInvalidCron(res, fields)) return;

  try {
    await writeSkillFile(fields);
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] custom "${name}" created via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `POST /dj/skills (${name}) failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Write a skill's SKILL.md from the admin edit form, then reload.
router.put('/dj/skills/:kind/file', requireAdmin, async (req, res) => {
  const kind = req.params.kind;
  const b = req.body || {};

  // Custom skill edit: same validation as create, minus the immutable slug.
  if (!SEEDED_KINDS.has(kind)) {
    if (!SLUG_RE.test(kind)) {
      return res.status(400).json({ error: `invalid skill name: ${kind}` });
    }
    if (!(await skillFileExists(kind))) {
      return res.status(404).json({ error: `no such custom skill: ${kind} — create it first` });
    }
    let fields: SkillFields;
    try {
      fields = buildCustomSkillFields(kind, b);
      // Without this the rewrite drops knobs the skill's tool.mjs declares (#1300).
      Object.assign(fields, resolveConfig(kind, b));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    if (rejectInvalidCron(res, fields)) return;
    try {
      await writeSkillFile(fields); // rewrites SKILL.md only; a sibling tool.mjs is left intact
      await loadSkills();
      syncSkillCrons();
      queue.log('scheduler', `[skills] custom "${kind}" edited via admin UI`);
      return res.json({ skills: skillCatalog() });
    } catch (err) {
      queue.log('error', `PUT /dj/skills/${kind}/file failed: ${err.message}`);
      return res.status(500).json({ error: err.message });
    }
  }

  // Built-in edit: same schema as a custom skill minus window/requiresKey, which
  // a built-in takes from its shipped template.
  const parsed = builtinSkillFileBodySchema.safeParse(b);
  if (!parsed.success) return res.status(400).json({ error: firstMessage(parsed.error) });
  const fields: SkillFields = skillFieldsFrom(kind, parsed.data);
  if (rejectInvalidCron(res, fields)) return;

  // Read off the RAW body: the declaration is runtime data from tool.mjs, so the
  // schema above deliberately does not own this tail.
  try {
    Object.assign(fields, resolveConfig(kind, b));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    await writeSkillFile(fields);
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] built-in "${kind}" edited via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `PUT /dj/skills/${kind}/file failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Set exactly which DJs run this skill (writes the same personas[].skills field
// as PersonaSkillsCard). The read-modify-write is server-side so the null
// sentinel ("all skills") is interpreted in one place.
router.put('/dj/skills/:slug/personas', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  const catalog = skillCatalog();
  if (!catalog.some((sk) => sk.name === slug)) {
    return res.status(404).json({ error: `no such skill: ${slug}` });
  }

  const raw = req.body?.personaIds;
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'personaIds must be an array of persona ids' });
  }
  const want = new Set<string>(raw);
  const s = settings.get();
  const known = new Set(s.personas.map((p) => p.id));
  const unknown = [...want].filter((id) => !known.has(id));
  if (unknown.length) {
    return res.status(400).json({ error: `unknown persona id(s): ${unknown.join(', ')}` });
  }

  const allSlugs = catalog.map((sk) => sk.name);
  let changed = false;
  const personas = s.personas.map((p) => {
    // `== null` must cover the "all skills" sentinel AND an absent key: the
    // seeded roster carries no `skills` until personas are saved once.
    const has = p.skills == null || p.skills.includes(slug);
    const should = want.has(p.id);
    if (has === should) return p;
    changed = true;
    // `should && !has` implies p.skills is an array (absent would mean has=true).
    if (should) return { ...p, skills: [...p.skills, slug] };
    const base = p.skills == null ? allSlugs : p.skills;
    return { ...p, skills: base.filter((sl) => sl !== slug) };
  });

  try {
    if (changed) await settings.update({ personas });
    queue.log('scheduler', `[skills] "${slug}" DJ assignments updated via admin UI`);
    res.json({
      personas: personas.map((p) => ({
        id: p.id,
        name: p.name,
        hasSkill: p.skills == null || p.skills.includes(slug),
      })),
    });
  } catch (err) {
    queue.log('error', `PUT /dj/skills/${slug}/personas failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Restore a built-in from the image template, overwriting BOTH SKILL.md and
// tool.mjs (the seeder won't auto-apply a newer tool.mjs once the file exists).
router.post('/dj/skills/:kind/reset', requireAdmin, async (req, res) => {
  const kind = req.params.kind;
  if (!SEEDED_KINDS.has(kind)) {
    return res.status(400).json({ error: `"${kind}" is not a built-in skill — only built-ins can be reset to default` });
  }
  try {
    await resetBuiltinSkill(kind);
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] built-in "${kind}" reset to default via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `POST /dj/skills/${kind}/reset failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Remove a custom skill's whole folder. Built-ins can only be disabled; the
// seeder restores a missing built-in folder on the next boot.
router.delete('/dj/skills/:slug', requireAdmin, async (req, res) => {
  const slug = req.params.slug;
  if (SEEDED_KINDS.has(slug)) {
    return res.status(400).json({ error: "built-in skills can't be deleted — disable them instead" });
  }
  if (!SLUG_RE.test(slug)) {
    return res.status(400).json({ error: `invalid skill name: ${slug}` });
  }
  if (!(await skillFileExists(slug))) {
    return res.status(404).json({ error: `no such custom skill: ${slug}` });
  }
  try {
    await rm(join(SKILLS_DIR, slug), { recursive: true, force: true });
    await loadSkills();
    syncSkillCrons();
    queue.log('scheduler', `[skills] custom "${slug}" deleted via admin UI`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `DELETE /dj/skills/${slug} failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /dj/skill-toggle — enable/disable a skill's autonomous firing
// Body: { name, on: true | false }
// Manual /dj/skill firing still works on a disabled skill (operator override).
// ---------------------------------------------------------------------------
router.post('/dj/skill-toggle', requireAdmin, async (req, res) => {
  const name = req.body?.name;
  const on = req.body?.on;
  if (!name || typeof name !== 'string' || typeof on !== 'boolean') {
    return res.status(400).json({ error: 'name (string) and on (boolean) are required' });
  }
  if (!skillCatalog().some(s => s.name === name)) {
    return res.status(400).json({ error: `unknown skill: ${name}` });
  }
  try {
    await settings.update({ skills: { enabled: { [name]: on } } });
    queue.log('scheduler', `skill ${name} ${on ? 'enabled' : 'disabled'}`);
    res.json({ skills: skillCatalog() });
  } catch (err) {
    queue.log('error', `/dj/skill-toggle failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});
