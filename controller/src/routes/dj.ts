import { showPreparation } from '../broadcast/show-preparation.js';
// Admin-gated DJ command center behind /admin/dash. Manual triggers are an
// operator override: they bypass the shouldFire frequency gate and cooldowns.
import express from 'express';
import cron from 'node-cron';
import AdmZip from 'adm-zip';
import { requireAdmin } from '../middleware/auth.js';
import { actorName, currentActor } from '../access/actor.js';
import { recordOperatorPress, withOperatorPress } from '../broadcast/operator-lines.js';
import { MIX_DROP_REASON_LABELS, seamAskBodySchema, type SeamAskBody, type SeamAskRefusal } from '../schemas/transitions.js';
import { operatorOnAir } from '../middleware/operator-on-air.js';
import { readBoothFeed } from '../broadcast/booth-feed.js';
import * as blocklist from '../music/blocklist.js';
import { audioUpload, zipUpload } from '../middleware/upload.js';
import { queue } from '../broadcast/queue.js';
import * as dj from '../llm/dj.js';
import { withHoldBypass } from '../llm/sdk.js';
import * as subsonic from '../music/subsonic.js';
import * as playlistStore from '../music/playlists.js';
import * as library from '../music/library.js';
import * as subFlows from '../music/sub-flow.js';
import { discardFlow } from '../music/sub-flow-playback.js';
import { isInstrumental } from '../music/lyric-vocal.js';
import * as settings from '../settings.js';
import { runStationId, runHourlyCheck, runLink, runBanter, runProgrammeIntro, runProgrammeFeature, runProgrammeOutro, refreshAutoPlaylist, syncSkillCrons } from '../broadcast/scheduler.js';
import { skillCatalog, runCapability, effectiveContextFields } from '../skills/_agent.js';
import * as sfxLib from '../broadcast/sfx.js';
import { VERBATIM_META } from '../broadcast/prompt-memory.js';
import { DROP_MAX_BYTES, DropRefused, dropBoothText, dropCapability, importDrop, newDropId, PLACED_DIR } from '../broadcast/voice-drop.js';
import { newPlacement, placeableSegments, SEGMENT_PLACEMENT, withPlacement, type PlacementScope } from '../broadcast/placed-line.js';
import { SEGMENT_LABELS } from '../broadcast/operator-lines.js';
import { loadSkills, loadedCapabilities, parseFrontmatter, parseTags, SEEDED_KINDS, RESERVED_KINDS, SLUG_RE, readTemplate, listCommunitySkills, readCommunitySkill } from '../skills/loader.js';
import { communitySkillConfig } from '../community/registry.js';
import { skillFieldsFrom, type SkillFileParsed, type SkillVoiceSlot } from '../schemas/skill.js';
import {
  builtinSkillFileBodySchema,
  customSkillFileBodySchema,
  normalizeSkillVoice,
  skillCreateBodySchema,
} from '../schemas/skill-server.js';
import { validateBody } from '../middleware/validate.js';
import { setStationMode, stationModeView, switchHeldMessage } from '../broadcast/station-mode.js';
import { stationModeBodySchema, type StationModeBody } from '../schemas/station-mode.js';
import {
  queueClearBodySchema, queueMoveBodySchema,
  type QueueClearBody, type QueueEditRefusal, type QueueMoveBody,
} from '../schemas/queue-edit.js';
import { firstMessage } from '../util/zod-error.js';
import { writeSkillFile, msToCooldownStr, resetBuiltinSkill } from '../skills/scaffold.js';
import {
  SKILL_BUNDLE_MAX_BYTES,
  SKILL_BUNDLE_MAX_ENTRIES,
  discardPendingTool,
  hasPendingTool,
  quarantineTool,
  readPendingTool,
  trustPendingTool,
  withSkillName,
} from '../skills/install.js';
import { isSafeZipEntry, readZipEntryCapped } from '../util/zip-entry.js';
import { coerceConfigValues, readConfigValues, type SkillConfigField } from '../skills/config-fields.js';
import { mapPool } from '../util/async-pool.js';
import { recentAlbumsQuery, recentAlbumsPage } from '../music/recent-albums.js';
import { readFile, rm, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { STATE_DIR } from '../config.js';
import { skipTrack, flowPlaybackStatus } from '../broadcast/liquidsoap-control.js';
import { programmePaused } from '../broadcast/listeners.js';
import { getFullContext } from '../context.js';
import { randomUUID } from 'node:crypto';
import * as silenceTrim from '../music/silence-trim.js';
import { nextShowBoundaryMs } from '../broadcast/show-boundary.js';
import { planBlock, blockLabel, blockPlayableSec, type BlockSong } from '../broadcast/block-queue.js';
import {
  queueBlockSchema,
  skipBodySchema,
  fadeBodySchema,
  type FadeBody,
  type FadeRefusalReason,
  type StopSpeechRefusalReason,
  QUEUE_BLOCK_ARTIST_LIMIT_DEFAULT,
  QUEUE_BLOCK_MAX_TRACKS,
  type QueueBlockBody,
  type SkipBody,
  type SkipRefusalReason,
  DJ_SEGMENT_TYPES,
  isDjSegmentType,
  type DjSegmentType,
} from '../schemas/dj.js';
import { SKIP_REFUSAL_MESSAGES } from '../broadcast/skip-policy.js';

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

// The subset of a Subsonic song toAdminRow reads to build a queue-ready row.
interface AdminSong {
  id: string;
  // Raw-Subsonic only; the never-play match prefers these over the name
  // fallback, so keep them even though no admin row renders them.
  albumId?: string | null;
  artistId?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  year?: number | null;
  genre?: string | null;
  duration?: number | null;
  path?: string | null;
  size?: number | null;
  replayGain?: { trackGain?: number | null; trackPeak?: number | null } | null;
}

const SAY_TEXT_MAX = 500;
// Duck level: 'dj-speak' → say.txt (heavy duck, solo DJ moment);
// 'link' → intro.txt (light duck, voice over the track).
const SAY_KINDS = ['dj-speak', 'link'];

router.get('/dj/show-preparation', requireAdmin, async (_req, res) => {
  const context = await getFullContext();
  res.json({ status: showPreparation.read({ context }).status });
});

router.post('/dj/show-preparation/retry', requireAdmin, async (_req, res) => {
  try {
    const context = await getFullContext();
    const view = await showPreparation.retry({ context });
    res.json({ status: view.status });
  } catch (error) {
    res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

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

// Manual voice DJ. mode 'raw' speaks text verbatim, 'styled' has the LLM write it
// in persona first. `sfx` airs under the opening words and, being a manual
// trigger, ignores the settings.sfx.enabled autonomy toggle. A raw line is
// stamped verbatim so later prompts never read it back (#1908); a styled one is
// the model's own words and stays in its memory like any other segment.
router.post('/dj/say', requireAdmin, operatorOnAir, async (req, res) => {
  const text = (typeof req.body?.text === 'string' ? req.body.text : '').trim().slice(0, SAY_TEXT_MAX);
  if (!text) return res.status(400).json({ error: 'text is required' });

  const kind = SAY_KINDS.includes(req.body?.kind) ? req.body.kind : 'dj-speak';
  const mode = req.body?.mode === 'styled' ? 'styled' : 'raw';

  // Validate up front so a typo is a 400, not a silent no-op inside playSfx
  // after the voice has already been rendered.
  const sfxName = (typeof req.body?.sfx === 'string' ? req.body.sfx : '').trim();
  if (sfxName && !(await sfxLib.getPath(sfxName))) {
    const names = (await sfxLib.list()).map(e => e.name).join(', ');
    return res.status(400).json({ error: `unknown sound effect: ${sfxName}${names ? `. Available: ${names}` : ''}` });
  }
  const placement = placementFor(req.body, res, 'say', { sfx: sfxName || null });
  if (placement === undefined) return;

  try {
    // An operator press goes through a paused model or voice (llm/sdk
    // withHoldBypass): manual triggers skip every automatic gate.
    const outcome = await placedOrNow(placement, () => withHoldBypass(async () => {
      let spoken = text;
      if (mode === 'styled') {
        spoken = await dj.generateAdLib({
          instruction: text,
          context: await getFullContext(),
          recap: queue.getDjRecap(),
          recentOpeners: queue.getRecentOpeners(),
        });
      }
      // A styled line's presenter names come from the operator's instruction when
      // it names them: the off-air-presenter guard takes the instruction as the
      // line's credits, as generateAdLib's writer does (host-name-policy.ts).
      // The booth line for this press is written when the line airs, beside it
      // (operator-lines.ts); a line that never airs writes none.
      return { spoken, ...(await withOperatorPress({ action: 'say' }, () =>
        queue.announce(spoken, kind, mode === 'raw' ? { meta: { ...VERBATIM_META } } : { credits: [text] }))) };
    }));
    const { spoken } = outcome;
    // Only a styled line can be one (raw is exempt). No voice, so no effect
    // under it, and an error so the Say box keeps the text for a retry.
    if (outcome.reason === 'stand-in') {
      return res.status(502).json({ error: 'the DJ wrote a stand-in, not a line, so nothing aired' });
    }
    // The instruction's own names are the line's (the writer was handed them),
    // so this is a word from another writing system the model slipped in.
    if (outcome.reason === 'script-leak') {
      return res.status(502).json({ error: 'the DJ\'s line slipped into another writing system, so nothing aired' });
    }
    // A presenter of this station who is not on the air, named in the line
    // though the instruction did not name them.
    if (outcome.reason === 'wrong-host') {
      return res.status(502).json({ error: 'the DJ\'s line named another presenter who is not on the air, so nothing aired' });
    }
    if (placement) {
      if (answerPlacement(res, placement, { mode, kind, spoken, sfx: sfxName || null })) return;
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    if (sfxName) void queue.playSfx(sfxName, { underVoice: true });
    res.json({ ok: true, mode, kind, spoken, sfx: sfxName || null });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/say failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Voice drops (broadcast/voice-drop.ts): the operator's own recording, aired
// like a RAW line. A console reads GET first, and an older station's 404 is
// its answer that drops aren't taken here.
// `places` (placed-line.ts) is how a console knows this station places a
// say, segment or skill with `before`: an older station's answer lacks it.
router.get('/dj/drop', requireAdmin, async (_req, res) => {
  res.json({
    ...(await dropCapability()),
    places: { say: true, segments: placeableSegments(DJ_SEGMENT_TYPES), skill: true },
  });
});

// Every press placed in the queue, with its words: drops and lines, in queue
// order then airing order. Admin only; the public GET /state shows a placed
// line's id, kind and length on its row, never words that have not aired.
router.get('/dj/placed', requireAdmin, (_req, res) => {
  res.json({ placed: queue.placedRead() });
});

// Why a placed drop's change can't take it (place or take back). A row whose
// bed is already queued is taken back and sent again when its drops no longer
// fit that bed (queue.refitBedForDrops), which a queue edit's refusals can stop.
const DROP_REFUSALS = {
  'not-queued': 'that track is no longer queued',
  airing: 'that track has started, so its change has passed',
  'break-armed': 'a pause-and-talk break is armed in the queue behind that track, so its bed cannot be resized',
  'mixer-busy': 'the mixer is busy; try again',
  flow: 'that track is part of a queued Flow, which airs as one sequence with protected joins: place it before the Flow or after it',
} as const;

// The placement a say, segment or skill asks for with `before`
// (placed-line.ts): null to air now (absent or ''), undefined once it has
// answered a refusal. Refused before a model or a voice runs: 400 when
// `before` is not a string or `notPlaceable` names why the press can't wait,
// 409 when the row can't take it now. placeVoice asks the row again as the
// words are placed.
function placementFor(
  body: unknown,
  res: express.Response,
  press: PlacementScope['press'],
  { sfx = null, notPlaceable }: { sfx?: string | null; notPlaceable?: () => string | null } = {},
): PlacementScope | null | undefined {
  const raw = (body as { before?: unknown } | null)?.before;
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    res.status(400).json({ error: 'before must be a queued row\'s qid' });
    return undefined;
  }
  const before = raw.trim();
  if (!before) return null;
  const why = notPlaceable?.() ?? null;
  if (why) {
    res.status(400).json({ error: why, reason: 'not-placeable' });
    return undefined;
  }
  const refused = queue.placeRefusalFor(before);
  if (refused) {
    res.status(409).json({ error: DROP_REFUSALS[refused], reason: refused });
    return undefined;
  }
  return newPlacement(before, press, { sfx });
}

// Run `fn` placed when there is a placement, else as it always ran.
function placedOrNow<T>(placement: PlacementScope | null, fn: () => Promise<T>): Promise<T> {
  return placement ? withPlacement(placement, fn) : fn();
}

// The refusal a placement met as it was placed (409, or 503 mixer-busy).
// True when it answered.
function answerPlacementRefusal(res: express.Response, placement: PlacementScope): boolean {
  const out = placement.outcome;
  if (!out || out.ok) return false;
  res.status(out.reason === 'mixer-busy' ? 503 : 409).json({ error: DROP_REFUSALS[out.reason], reason: out.reason });
  return true;
}

// A say's answer once its line was placed, or the refusal it met. True when it
// answered.
function answerPlacement(res: express.Response, placement: PlacementScope, extra: Record<string, unknown> = {}): boolean {
  if (answerPlacementRefusal(res, placement)) return true;
  const out = placement.outcome;
  if (!out?.ok) return false;
  res.json({ ok: true, ...extra, placed: { id: placement.id, before: placement.before, durationSec: out.durationSec } });
  return true;
}

// The take arrives as the multipart field `file`. Without `before` it airs at
// once over the lowered music, on the voice chain behind any speech already
// queued. With `before` (a queued row's qid, as GET /state names it) it waits
// in the queue and airs at the change into that track, in place of its link.
router.post('/dj/drop', requireAdmin, operatorOnAir, audioUpload('file', DROP_MAX_BYTES), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'file is required' });
  const before = typeof req.body?.before === 'string' ? req.body.before.trim() : '';
  let drop: { wavPath: string; durationSec: number };
  try {
    drop = await importDrop(file.buffer, file.originalname, before ? { dir: PLACED_DIR } : {});
  } catch (err) {
    if (err instanceof DropRefused) return res.status(err.status).json({ error: err.message });
    queue.log('error', `/dj/drop import failed: ${(err as Error).message}`);
    return res.status(500).json({ error: (err as Error).message });
  }
  if (before) {
    const by = actorName();
    const placed = await queue.placeDrop(before, { id: newDropId(), wavPath: drop.wavPath, durationSec: drop.durationSec, ...(by ? { by } : {}) });
    if (!placed.ok) {
      await rm(drop.wavPath, { force: true });
      return res.status(placed.reason === 'mixer-busy' ? 503 : 409).json({ error: DROP_REFUSALS[placed.reason], reason: placed.reason });
    }
    const id = placed.item.drops!.at(-1)!.id;
    return res.json({ ok: true, placed: { id, before, durationSec: drop.durationSec } });
  }
  try {
    // The booth line for this press is written when the drop airs, beside it
    // (operator-lines.ts); a drop that never airs writes none.
    const outcome = await withOperatorPress({ action: 'drop' }, () =>
      queue.announce(dropBoothText(drop.durationSec), 'dj-speak', { clip: drop.wavPath, meta: { ...VERBATIM_META } }));
    if (!outcome.accepted) {
      await rm(drop.wavPath, { force: true });
      return res.status(502).json({ error: 'nothing aired, see the booth log' });
    }
    res.json({ ok: true, durationSec: drop.durationSec, deferred: outcome.deferred });
  } catch (err) {
    await rm(drop.wavPath, { force: true });
    queue.log('error', `/dj/drop failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// Takes a placed drop, or a placed say, segment or skill (placed-line.ts: every
// clip of the press, by the id it was placed with), back out of the queue,
// before its change starts. Both
// refusals are 409, as a queue edit's are: `airing` once its change has
// started, `not-queued` once it aired, went with its row, or never was.
router.delete('/dj/drop/:id', requireAdmin, operatorOnAir, async (req, res) => {
  const removed = await queue.removeDrop(req.params.id);
  if (removed.ok) return res.json({ ok: true });
  res.status(removed.reason === 'mixer-busy' ? 503 : 409).json({
    error: removed.reason === 'not-queued' ? 'that drop or line is no longer in the queue' : DROP_REFUSALS[removed.reason],
    reason: removed.reason,
  });
});

// Fire a voice segment on demand. Keyed on the one list (schemas/dj.ts
// DJ_SEGMENT_TYPES), so a type there without a runner does not compile.
const SEGMENTS: Record<DjSegmentType, () => Promise<string | null>> = {
  'station-id': runStationId,
  hourly: runHourlyCheck,
  link: runLink,
  // Needs a show with guests on air; ignores the show's banter toggle.
  banter: runBanter,
  // Need a programme show on air; bypass the listener/budget gates and the
  // beat-already-aired flags like every manual trigger.
  'programme-intro': runProgrammeIntro,
  'programme-feature': runProgrammeFeature,
  'programme-outro': runProgrammeOutro,
};

router.post('/dj/segment', requireAdmin, operatorOnAir, async (req, res) => {
  const type = req.body?.type;
  // The list, never a property lookup: `SEGMENTS[type]` also answered an
  // inherited name ("constructor") with a function that was not a runner.
  if (!isDjSegmentType(type)) {
    return res.status(400).json({ error: `type must be one of: ${DJ_SEGMENT_TYPES.join(', ')}` });
  }
  const run = SEGMENTS[type];
  // Placed (placed-line.ts): only a segment that is not about the moment it
  // is written in, and only before a row that can take it now.
  const placement = placementFor(req.body, res, 'segment', {
    notPlaceable: () => {
      const rule = SEGMENT_PLACEMENT[type];
      return rule.placeable ? null : `a ${SEGMENT_LABELS[type].toLowerCase()} can't be placed: ${rule.why}`;
    },
  });
  if (placement === undefined) return;
  try {
    // null: the queue refused the line. An error, not a success in the words of
    // a line that never aired: the dash toast prints `spoken` as "on air", and
    // the booth log already says why.
    // Its booth line is written when the line airs (operator-lines.ts).
    const spoken = await placedOrNow(placement, () => withHoldBypass(() => withOperatorPress({ action: 'segment', type }, () => run())));
    if (placement) {
      if (spoken !== null && answerPlacement(res, placement, { type, spoken })) return;
      if (answerPlacementRefusal(res, placement)) return;
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    if (spoken === null) return res.status(502).json({ error: 'nothing aired, see the booth log' });
    res.json({ ok: true, type, spoken });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/segment ${type} failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Run a named skill on demand (operator override).
router.post('/dj/skill', requireAdmin, operatorOnAir, async (req, res) => {
  const name = req.body?.name;
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: 'name is required' });
  }
  // Placed (placed-line.ts): the skill writes without the clock reading or
  // the track on air now, and one with nothing to say without them stands down.
  const placement = placementFor(req.body, res, 'skill');
  if (placement === undefined) return;
  try {
    // `aired: false` is a 200, not an error: the skill ran and had nothing worth
    // saying (#1412), and the operator gets the reason.
    // Its booth line is written when the line airs (operator-lines.ts); a run
    // with nothing to say writes none. Never the skill's name: skills stay off
    // the public reads.
    const run = await placedOrNow(placement, () =>
      withHoldBypass(() => withOperatorPress({ action: 'skill' }, async () => runCapability(name, await getFullContext()))));
    if (placement && answerPlacementRefusal(res, placement)) return;
    // With `before`, a line that was written is placed: `placed` says where.
    // `aired: false` still means the skill had nothing worth saying.
    if (placement && run.aired && !placement.outcome?.ok) {
      return res.status(502).json({ error: 'nothing was placed, see the booth log' });
    }
    res.json({
      ok: true,
      name,
      aired: run.aired,
      queued: run.queued,
      deferred: run.deferred,
      spoken: run.text,
      reason: run.reason,
      ...(placement
        ? { placed: placement.outcome?.ok ? { id: placement.id, before: placement.before, durationSec: placement.outcome.durationSec } : null }
        : {}),
    });
  } catch (err) {
    if (placement && answerPlacementRefusal(res, placement)) return;
    queue.log('error', `/dj/skill ${name} failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Rebuild the Liquidsoap fallback auto-playlist now.
router.post('/dj/refresh-playlist', requireAdmin, async (req, res) => {
  try {
    await refreshAutoPlaylist();
    res.json({ ok: true });
  } catch (err) {
    queue.log('error', `/dj/refresh-playlist failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Toggle between-track DJ links (mirrors POST /auto-pick).
// Like /auto-pick, a switch within Auto: outside it, reported off and a write
// refused with the stored switch untouched (routes/settings/station.ts).
router.post('/dj/auto-link', requireAdmin, (req, res) => {
  const mode = stationModeView();
  if (typeof req.body?.on === 'boolean') {
    if (mode.runsAs !== 'auto') {
      return res.status(409).json({ error: switchHeldMessage('auto-link', mode), autoLink: false, mode });
    }
    queue.autoLink = req.body.on;
  }
  queue.log('scheduler', `auto-link ${queue.autoLink ? 'enabled' : 'disabled'}`);
  res.json({ autoLink: queue.effectiveAutoLink(), mode });
});

// The station mode (subwave-pro#25, broadcast/station-mode.ts). Its own on-air
// route, not a settings field: a token with the `air` scope will be allowed to
// switch it (S6), never the admin settings write. Setting the mode it already
// has changes and stamps nothing, but is still an on-air press, so it restarts
// the auto-return clock (S19, operatorOnAir); both answers carry that clock as
// `autoReturn`. The surface is the web admin when the request carries
// X-Subwave-Console (lib/adminAuth.ts sends it), else the API.
router.get('/dj/mode', requireAdmin, (_req, res) => {
  res.json(stationModeView());
});

router.post('/dj/mode', requireAdmin, operatorOnAir, validateBody(stationModeBodySchema), async (req, res) => {
  const { mode } = req.body as StationModeBody;
  try {
    const via = req.get('X-Subwave-Console') ? 'web-admin' : 'api';
    const { changed, view } = await setStationMode(mode, { reason: 'operator', via });
    res.json({ ...view, changed });
  } catch (err) {
    queue.log('error', `/dj/mode failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// The admin seam read (getsubwave/desktop#20): what the controller armed for
// each seam, the markers' start stamps, and the labels and drop reasons in the
// controller's own words (shape: schemas/transitions.ts seamReadSchema). Its
// own route rather than admin-only fields on GET /state, which is a public
// allowlist: none of this may join it. Answered from memory, so a console may
// read it once a second near a seam.
router.get('/dj/seam', requireAdmin, (_req, res) => {
  try {
    res.json(queue.seamRead());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// The console's booth feed: GET /session, plus the lines the operator stopped,
// marked `meta.cut` (#2759). Listeners never get those, so they can't ride the
// public read.
router.get('/dj/session', requireAdmin, (_req, res) => {
  res.json(readBoothFeed('operator'));
});

// Fade out now (S7, perminder-klair/subwave-pro#54; rules in
// broadcast/fade-policy.ts, the ramp in radio.liq's FADE OUT NOW block). Ends
// the track on air with a fade instead of skip's hard cut: the mixer ramps the
// music to silence over the station's fade length, then skips, so the next
// queued track (else the fallback) starts as the fade ends. Body: { expectId? },
// which makes it targeted, as for skip.
// 200 { ok, fade: { trackId, title, artist, startedAt, durationSec, next }, next:
// 'pending' | 'fallback' }: `pending` while the held pick is still being
// committed (the press never waits for it), and the seam read's `fade.next`
// then says `queued` or `fallback`. While it runs, GET /dj/seam carries `fade`; every
// seam read carries `fadeOut.durationSec`, which is how a console knows the
// station has this. Admin only; a token will need the `air` scope (S6).
const FADE_REFUSAL_MESSAGES: Record<FadeRefusalReason, string> = {
  ...SKIP_REFUSAL_MESSAGES,
  'programme-paused': 'the programme is paused (nobody is listening, or the station is off air) — nothing faded',
  ending: 'that track ends on its own sooner than a fade would — nothing faded',
  'already-fading': 'a fade is already running',
  'nothing-on-air': 'the station has no track on air it knows of — nothing faded',
  'blend-queued': 'a stem blend is queued behind this track, and it would bring the track back after the fade — nothing faded',
  'mixer-too-old': 'the mixer has no fade: rebuild the broadcast image (docker compose up -d --build broadcast)',
};

router.post('/dj/fade', requireAdmin, operatorOnAir, validateBody(fadeBodySchema), async (req, res) => {
  const { expectId } = req.body as FadeBody;
  try {
    const result = await queue.fadeOutNow(expectId ?? null);
    if (!result.ok) {
      queue.log('scheduler', `operator fade refused — ${FADE_REFUSAL_MESSAGES[result.reason]}`, { reason: result.reason, expectId });
      return res.status(result.reason === 'mixer-too-old' ? 503 : 409).json({
        error: FADE_REFUSAL_MESSAGES[result.reason],
        reason: result.reason,
        ...(result.onAirId !== undefined ? { onAirId: result.onAirId } : {}),
      });
    }
    recordOperatorPress({ action: 'fade', track: { title: result.fade.title, artist: result.fade.artist } });
    res.json({ ok: true, fade: result.fade, next: result.next });
  } catch (err) {
    queue.log('error', `/dj/fade failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message });
  }
});

// Stop speech (#2759; the fade in radio.liq's STOP SPEECH block). Fades out what
// the DJ is saying and drops the rest of that segment; the song plays on, and a
// pause-and-talk break or a bed gives way to the next one. Sound effects and an
// over-music jingle ID are left alone. No body.
// 200 { ok }. 409 { error, reason } when nothing was stopped, 503 on a mixer
// without the command. Admin only; a token needs the `air` scope.
const STOP_SPEECH_REFUSAL_MESSAGES: Record<StopSpeechRefusalReason, string> = {
  'no-speech': 'nothing is being said right now, so nothing was stopped',
  'programme-paused': 'the programme is paused (nobody is listening, or the station is off air), so nothing was stopped',
  'mixer-too-old': 'the mixer cannot stop speech: rebuild the broadcast image (docker compose up -d --build broadcast)',
};

router.post('/dj/speech/stop', requireAdmin, operatorOnAir, async (_req, res) => {
  try {
    const result = await queue.stopSpeech();
    if (!result.ok) {
      return res.status(result.reason === 'mixer-too-old' ? 503 : 409)
        .json({ error: STOP_SPEECH_REFUSAL_MESSAGES[result.reason], reason: result.reason });
    }
    // One booth line per stop: a second press while it fades stops nothing more.
    if (result.stopped !== 'already') recordOperatorPress({ action: 'stop-speech', midLine: result.stopped === 'line' });
    res.json({ ok: true });
  } catch (err) {
    queue.log('error', `/dj/speech/stop failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message });
  }
});

// The operator's transition ask (#2511; rules in broadcast/seam-ask-policy.ts).
// Body: { expectId, effect, side? }. Sets (or, with `effect: null`, clears)
// the operator's ask on one side of an upcoming track the drain has not
// reached, `expectId` naming it as /dj/fade names its own (asks ahead: the
// seam read marks those rows `takesAsk`): an entry gesture shapes the seam
// into it, an exit
// gesture the seam out of it; `normal` asks for a plain crossfade on `side`
// (default entry). It replaces the DJ's ask on that side at the drain, which
// judges it as it judges the DJ's.
// 200 { ok, trackId, side, effect, operatorAsk }: the track's ask as it now
// stands (null once neither side holds one). 409 { error, reason } when it
// changed nothing: `track-changed`, `handed-over`, or the drain's own strip
// code for a gesture it would take back. The seam read (GET /dj/seam) carries
// the ask as `operatorAsk`, and `askedBy` credits each side on its own.
// Admin only; a token needs the `air` scope (S6).
const SEAM_ASK_TARGET_MESSAGES = {
  'track-changed': 'that track is no longer in the queue — nothing changed',
  'handed-over': 'that track has already been handed to the mixer, so its seam is set — nothing changed',
} as const;

const seamAskRefusalMessage = (reason: SeamAskRefusal): string =>
  reason === 'track-changed' || reason === 'handed-over'
    ? SEAM_ASK_TARGET_MESSAGES[reason]
    : `the mixer would not air that here (${MIX_DROP_REASON_LABELS[reason].toLowerCase()}) — nothing changed`;

router.post('/dj/seam/ask', requireAdmin, operatorOnAir, validateBody(seamAskBodySchema), (req, res) => {
  const { expectId, effect, side } = req.body as SeamAskBody;
  try {
    const result = queue.askSeam(expectId, effect, side, actorName() ?? null);
    if (!result.ok) {
      const error = seamAskRefusalMessage(result.reason);
      queue.log('mix', `operator transition ask refused — ${error}`, { reason: result.reason, expectId, effect, side });
      return res.status(409).json({ error, reason: result.reason });
    }
    const track = result.item.track;
    recordOperatorPress({ action: 'transition', effect, side: result.side, track, ...(result.ahead ? { ahead: true } : {}) });
    res.json({ ok: true, trackId: track.id ?? null, side: result.side, effect, operatorAsk: track.operatorAsk ?? null });
  } catch (err) {
    queue.log('error', `/dj/seam/ask failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});

// Force-end the current track. Admin-only: there is no listener-facing skip.
// Commits the queued pick first (#1300) so the skip airs what the admin queue
// shows as next rather than an auto.m3u fill; the response says which happened.
//
// `expectId` (#2017) makes it a TARGETED skip: 409 with skip-policy's reason,
// nothing skipped, unless that track is still on air. Checked twice: before the
// commit, so a skip already moot forces no drain and waits out no 20s, and
// again after it, immediately before the telnet skip, because the song can end
// inside that wait. A refusal after the commit leaves the pick committed; it
// airs next anyway, as the admin queue shows. No id: the bare skip.
//
// Either kind is refused while the programme is frozen (`programme-paused`):
// at once on a pause the controller knows of, so no pick is committed hours
// before anyone hears it, and otherwise on the mixer's own answer. The mixer
// used to say OK there and skip only its silence.
router.post('/dj/skip', requireAdmin, operatorOnAir, validateBody(skipBodySchema), async (req, res) => {
  const { expectId } = req.body as SkipBody;
  const refuse = (
    refusal: { reason: SkipRefusalReason; onAirId?: string | null },
    prep: { pending: boolean; committed: boolean } = { pending: false, committed: false },
  ) => {
    const error = SKIP_REFUSAL_MESSAGES[refusal.reason];
    queue.log('scheduler', `operator skip refused — ${error}`, { reason: refusal.reason, expectId });
    // The operator meant to end a track and it played on: say so.
    recordOperatorPress({ action: 'skip-refused', reason: refusal.reason });
    return res.status(409).json({ error, reason: refusal.reason, onAirId: refusal.onAirId, pending: prep.pending, committed: prep.committed });
  };
  try {
    if (programmePaused()) return refuse({ reason: 'programme-paused' });
    if (expectId) {
      const refusal = await queue.skipTargetRefusal(expectId);
      if (refusal) return refuse(refusal);
    }
    const prep = await queue.commitBeforeSkip();
    if (expectId) {
      const refusal = await queue.skipTargetRefusal(expectId);
      if (refusal) return refuse(refusal, prep);
    }
    // The track the skip ends, read before it does.
    const skipped = queue.current?.track ?? null;
    if (await skipTrack() === 'paused') return refuse({ reason: 'programme-paused' }, prep);
    recordOperatorPress({ action: 'skip', track: skipped });
    if (prep.pending && !prep.committed) {
      queue.log('scheduler', `track skipped by operator — queued pick not confirmed in dj_queue after ${Math.round(prep.waitedMs / 1000)}s; the auto playlist may fill the slot first`);
    } else {
      queue.log('scheduler', 'track skipped by operator');
    }
    res.json({ ok: true, pending: prep.pending, committed: prep.committed });
  } catch (err) {
    queue.log('error', `/dj/skip failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ── Queue editing (S2, subwave-pro#26) ─────────────────────────────────────
// Rules in broadcast/queue-edit-policy.ts. Every answer, success or refusal,
// carries the order as it is now (`queueRev` and `upcoming`, the same rows as
// GET /state), so a console redraws from it rather than guessing. Admin only;
// a token will need the `air` scope (S6).

const QUEUE_EDIT_STATUS: Record<QueueEditRefusal, number> = {
  'queue-changed': 409,
  'not-queued': 409,
  committed: 409,
  'break-armed': 409,
  'ai-pick': 403,
  'out-of-range': 400,
  'mixer-busy': 503,
  flow: 409,
};

const QUEUE_EDIT_MESSAGES: Record<QueueEditRefusal, string> = {
  'queue-changed': 'the queue changed before your edit, so nothing moved: this is the order now',
  'not-queued': 'that row is no longer in the queue',
  committed: 'that track has already left the queue for the mixer: nothing can move it or go ahead of it',
  'break-armed': 'a pause-and-talk break is queued ahead of that track, so it cannot move',
  'ai-pick': 'in Auto the DJ\'s own picks keep their places: move your rows around them, or switch to Manual',
  'out-of-range': 'there is no place there to move it to',
  'mixer-busy': 'the mixer was busy with the queue just then, so nothing moved: try again in a moment',
  flow: 'a Flow moves only as one sequence: its tracks stay together, nothing goes between them, and once it is with the mixer the order around it holds',
};

/** The order as it is now: the revision and the upcoming rows of GET /state. */
function queueOrderNow() {
  const snap = queue.snapshot() as { queueRev: string; upcoming: unknown[] };
  return { queueRev: snap.queueRev, upcoming: snap.upcoming };
}

function refuseQueueEdit(res: express.Response, reason: QueueEditRefusal) {
  return res.status(QUEUE_EDIT_STATUS[reason]).json({ error: QUEUE_EDIT_MESSAGES[reason], reason, ...queueOrderNow() });
}

// Play next, one place up or down, or to an index.
// Body: { qid, to: 'next' | 'up' | 'down' | number, expectRev }.
// 200 { ok, moved, landedAfterCommitted, queueRev, upcoming }. `moved: false`
// when the row was already there; `landedAfterCommitted` when Play next put it
// second, behind the one track already on its way to air.
router.post('/dj/queue/move', requireAdmin, operatorOnAir, validateBody(queueMoveBodySchema), async (req, res) => {
  const { qid, to, expectRev } = req.body as QueueMoveBody;
  try {
    const result = await queue.moveUpcoming(qid, to, expectRev);
    if (!result.ok) return refuseQueueEdit(res, result.reason);
    if (result.moved) {
      recordOperatorPress(result.direction === 'next'
        ? { action: 'play-next', track: result.track }
        : { action: 'move', direction: result.direction === 'up' ? 'up' : 'down', track: result.track });
    }
    res.json({ ok: true, moved: result.moved, landedAfterCommitted: result.landedAfterCommitted, ...queueOrderNow() });
  } catch (err) {
    queue.log('error', `/dj/queue/move failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message, ...queueOrderNow() });
  }
});

// Clear upcoming. Body: { expectRev }.
// 200 { ok, removed, kept: [{ qid, reason }], queueRev, upcoming }. The one
// track already on its way to air stays (`committed`), and in Auto so do
// listener requests (`listener-request`).
router.post('/dj/queue/clear', requireAdmin, operatorOnAir, validateBody(queueClearBodySchema), async (req, res) => {
  const { expectRev } = req.body as QueueClearBody;
  try {
    const result = await queue.clearUpcoming(expectRev);
    if (!result.ok) return refuseQueueEdit(res, result.reason);
    if (result.removed > 0) recordOperatorPress({ action: 'clear', removed: result.removed });
    res.json({ ok: true, removed: result.removed, kept: result.kept, ...queueOrderNow() });
  } catch (err) {
    queue.log('error', `/dj/queue/clear failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message, ...queueOrderNow() });
  }
});

// Remove a not-yet-aired track. 409 once it has left Liquidsoap's dj_queue (that
// is /dj/skip territory). Admin-only, mirroring skip.
//
// S2 adds two optional query parameters, so an older console's bare
// DELETE works exactly as before: `qid` names the row (a track id is not unique
// in a block), and `expectRev` makes it a checked edit, refused with 409
// `queue-changed` and the order now when the queue moved first. A checked
// remove answers with the order now as well.
router.delete('/dj/queue/:trackId', requireAdmin, operatorOnAir, async (req, res) => {
  const qid = typeof req.query?.qid === 'string' && req.query.qid ? req.query.qid : null;
  const expectRev = typeof req.query?.expectRev === 'string' && req.query.expectRev ? req.query.expectRev : null;
  try {
    if (qid || expectRev) {
      const result = await queue.removeUpcomingChecked({ trackId: req.params.trackId, qid, expectRev });
      if (!result.ok) return refuseQueueEdit(res, result.reason);
      recordOperatorPress({ action: 'remove', track: result.track });
      return res.json({ removed: true, ...queueOrderNow() });
    }
    const track = queue.upcoming.find(i => i.track?.id === req.params.trackId)?.track ?? null;
    const result = await queue.removeUpcoming(req.params.trackId);
    if (result.ok) recordOperatorPress({ action: 'remove', track });
    if (!result.ok) {
      const msg = result.reason === 'already-playing'
        ? 'too late to cancel — the track already left the queue'
        : 'track is not in the queue';
      return res.status(409).json({ error: msg, reason: result.reason });
    }
    res.json({ removed: true });
  } catch (err) {
    queue.log('error', `/dj/queue remove failed: ${err.message}`);
    res.status(502).json({ error: err.message });
  }
});

// Queue-ready admin row: Subsonic song + the library index's tags and analysis
// columns (the index is the only source of either).
function toAdminRow(s: AdminSong) {
  const tag = library.get(s.id);
  // Match the SOURCE song, not the row below: the row drops albumId/artistId,
  // demoting an album/artist block to its normalised-name fallback.
  const blocked = blocklist.matchOf(s);
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    year: s.year ?? null,
    originalYear: tag?.originalYear ?? null,
    originalYearSource: tag?.originalYearSource ?? null,
    isCompilation: tag?.isCompilation ?? null,
    eraUntrusted: tag?.eraUntrusted ?? null,
    genre: s.genre ?? null,
    duration: s.duration ?? null,
    // Lets getLocalPath() use the on-disk file when MUSIC_LIBRARY_PATH is mounted.
    path: s.path ?? null,
    // What it checks a real path mapped onto the mount against, with the title.
    size: s.size ?? null,
    // Deliberately NOT `?? null`: an absent key drops out of the JSON round trip
    // and stays undefined, telling applyLoudnessGain to re-fetch the song.
    replayGain: s.replayGain,
    moods: tag?.moods ?? [],
    energy: tag?.energy ?? null,
    source: tag?.source ?? null,
    bpm: tag?.bpm ?? null,
    musicalKey: tag?.musicalKey ?? null,
    loudnessLufs: tag?.loudnessLufs ?? null,
    paceMean: tag?.paceMean ?? null,
    // Shared measured-duration classification, as in /library/browse.
    instrumental: isInstrumental(tag),
    // /dj/search returns blocked rows on purpose; this is what marks them.
    blockedBy: blocked ? blocklist.refOf(blocked) : null,
  };
}

// Library search for the manual queue UI; limit/offset page through search3.
router.get('/dj/search', requireAdmin, async (req, res) => {
  const q = (typeof req.query?.q === 'string' ? req.query.q : '').trim();
  if (!q) return res.status(400).json({ error: 'q is required' });
  const limit = Math.min(Math.max(parseInt(String(req.query?.limit || ''), 10) || 30, 1), 100);
  const offset = Math.max(parseInt(String(req.query?.offset || ''), 10) || 0, 0);
  try {
    await library.load();
    // The operator must still find never-play tracks to review them; queueing
    // one is refused at the queue gate with a 409.
    const songs = await subsonic.search(q, { songCount: limit, songOffset: offset, includeBlocked: true });
    const results = songs.map(toAdminRow);
    // search3 returns no total, so a full page is the only "more" signal.
    res.json({ results, hasMore: results.length === limit });
  } catch (err) {
    queue.log('error', `/dj/search failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// The server's and the station's playlists, for the show editor's playlist-anchor multi-select.
router.get('/dj/playlists', requireAdmin, async (_req, res) => {
  try {
    const playlists = await playlistStore.getPlaylists();
    const results = (Array.isArray(playlists) ? playlists : []).map((p) => ({
      id: p.id,
      name: p.name,
      songCount: p.songCount ?? null,
      source: playlistStore.isStationPlaylistId(p.id) ? 'station' : 'server',
    }));
    res.json({ results });
  } catch (err) {
    queue.log('error', `/dj/playlists failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Recently added tracks. Navidrome sorts only albums by recency, so expand the
// newest albums into songs and flatten. With `albums=N&offset=M` it answers a
// page of whole albums with a header per album (music/recent-albums.ts, the
// admin Tracks list); without, the first `limit` songs, as before.
router.get('/dj/recent', requireAdmin, async (req, res) => {
  const paged = recentAlbumsQuery(req.query as Record<string, unknown>);
  if (paged) {
    try {
      await library.load();
      const page = await recentAlbumsPage(paged, {
        listAlbums: (size, offset) => subsonic.getRecentlyAddedAlbums({ size, offset }),
        albumSongs: id => subsonic.getAlbum(id),
        // The same bounded fan-out as below (#786).
        mapAlbums: (albums, fn) => mapPool(albums, 5, fn),
        toRow: toAdminRow,
      });
      res.json({ results: page.rows, albums: page.albums, nextOffset: page.nextOffset });
    } catch (err) {
      queue.log('error', `/dj/recent failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
    return;
  }
  const limit = Math.min(Math.max(parseInt(String(req.query?.limit || ''), 10) || 20, 1), 50);
  try {
    await library.load();
    const albums = await subsonic.getRecentlyAddedAlbums({ size: limit });
    // Bounded fan-out: unbounded Promise.all fired ~21 parallel getAlbum calls
    // and tipped a loaded Navidrome into failures (#786).
    const songLists = await mapPool(albums, 5, (a: { id: string }) =>
      subsonic.getAlbum(a.id).catch(() => []),
    );
    const results = songLists.flat().slice(0, limit).map(toAdminRow);
    res.json({ results });
  } catch (err) {
    queue.log('error', `/dj/recent failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Push a /dj/search result to the queue. No DJ intro is generated; an auto-link
// still fires if auto-link is on.
router.post('/dj/queue-track', requireAdmin, operatorOnAir, async (req, res) => {
  const track = req.body || {};
  if (!track.id || !track.title) {
    return res.status(400).json({ error: 'id and title are required' });
  }
  try {
    // Library and Observatory share this single-track operator
    // endpoint. Resolve before push; album blocks and listener requests have
    // their own ordering policies and must not expand implicitly here.
    const flow = subFlows.list().find(flow => flow.enabled && flow.tracks.some(member => member.id === track.id));
    if (flow) {
      let prepared: Awaited<ReturnType<typeof subFlows.preparePlayback>> | null = null;
      try {
        if (queue.current?.flow || queue.upcoming.some(item => item.flow)) throw new Error('A Flow is already queued or playing.');
        await flowPlaybackStatus();
        prepared = await subFlows.preparePlayback(flow.id, flow.revision);
        const queueDepth = await queue.queueFlow(prepared);
        const first = prepared.members[0]!;
        return res.json({
          ok: true,
          track: { id: first.id, title: first.title, artist: first.artist },
          flow: { id: flow.id, name: flow.name, size: prepared.members.length },
          reason: `“${track.title}” is part of Flow “${flow.name}”; queued all ${prepared.members.length} tracks starting with “${first.title}”.`,
          queuePosition: queueDepth - prepared.members.length + 1,
          queueDepth,
        });
      } catch (error) {
        if (prepared) await discardFlow(prepared);
        // Refuse the whole unit; never silently fall back to the clicked member.
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { status: 409 });
      }
    }
    // Explicit operator action — bypass the request/AI dedup guard (#619) so a
    // deliberate manual queue always fires, even for an already-queued track.
    //
    // `requestedBy: 'studio'` earns the four air-path exemptions a request has
    // (length cap, show-boundary cut, bed reason, sub-crossfade warning);
    // `operator: true` says it is not a listener waiting in line, so it does
    // not consume a `requests.maxPending` slot. The two are separate questions
    // — see queue.pendingListenerRequests().
    const queuePosition = await queue.push({
      track, requestedBy: 'studio', operator: true, allowDuplicate: true,
    });
    if (queuePosition === -2) {
      // The blocklist is absolute: even manual queueing is refused.
      return res.status(409).json({ error: 'track is on the never-play blocklist — unblock it first (Library → Tidy up → Blocked)' });
    }
    // Once push() took it: the booth says what the operator queued.
    if (queuePosition >= 0) recordOperatorPress({ action: 'queue', track: { title: track.title, artist: track.artist || null } });
    res.json({
      ok: true,
      track: { title: track.title, artist: track.artist || null },
      queuePosition,
    });
  } catch (err) {
    queue.log('error', `/dj/queue-track failed: ${err.message}`);
    res.status(err.status === 409 ? 409 : 500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /dj/queue-block — queue a whole album, or a run of tracks by one
// artist, as ONE explicit operator action (#1622 FR 4, Discord ask in #1568).
//
// This is `POST /dj/queue-track` thirty times with the two things doing it by
// hand cannot get right: the record's own running order, and a report of what
// the never-play list refused.
//
// WHAT IS AND IS NOT BYPASSED
// ---------------------------
// Nothing new. Each track goes through `queue.push()` with exactly the two
// opt-outs the single-track route already carries — `allowDuplicate: true` past
// the #619 dedup guard, and `requestedBy: 'studio'`, which is the discriminator
// the #447 length cap, the show-boundary cut (#1574) and the bed's request
// reason (#1465) all read. `picker.albumHours` and the artist guard are PICK
// paths and an operator push reaches neither; the block's presence in
// `upcoming` feeds `queue.recentAlbumKeys`, which is the cooldown doing the
// right thing (the picker will not add more of this record behind the block).
//
// The never-play blocklist is NOT bypassed — absolute, requests included. The
// plan reads `blocklist.hitOf` so the response can NAME each refusal, but the
// refusal itself still happens in `push()`, and a `-2` from it is recorded as a
// skip whether or not the plan predicted it.
//
// `operator: true` keeps the block out of the listener request line — see
// queue.pendingListenerRequests().
// ---------------------------------------------------------------------------

// A block's tracks, plus what to call it. Throws a `{ status, error }` shape
// the route turns into a response.
async function resolveBlockSource(body: QueueBlockBody): Promise<{ songs: BlockSong[]; name: string | null; artist: string | null }> {
  const fail = (status: number, error: string) => Object.assign(new Error(error), { status });

  // A playlist (S2), by id: its own order, or shuffled. The name is
  // read off the playlist list, since getPlaylist answers with songs only.
  if (body.kind === 'playlist') {
    let songs: BlockSong[] = [];
    try { songs = await playlistStore.getPlaylist(body.id!); } catch { /* reported below */ }
    if (!songs.length) throw fail(404, 'that playlist is empty or does not exist');
    let name: string | null = null;
    try {
      const lists = await playlistStore.getPlaylists();
      name = (Array.isArray(lists) ? lists : []).find((p: { id?: string }) => p.id === body.id)?.name ?? null;
    } catch { /* the label falls back to "Playlist" */ }
    return { songs, name, artist: null };
  }

  // A seed track resolves BOTH kinds, because the admin row UI never sees an
  // albumId or an artistId — the same reason POST /library/blocklist resolves
  // from a trackId.
  let seed: any = null;
  if (body.trackId) {
    try { seed = await subsonic.getSong(body.trackId); } catch { /* reported below */ }
    if (!seed) throw fail(404, 'track not found');
  }

  if (body.kind === 'album') {
    const albumId = body.id || seed?.albumId;
    if (!albumId) throw fail(404, 'album not resolvable for this track');

    const songs: BlockSong[] = await subsonic.getAlbum(albumId);
    if (!songs.length) throw fail(404, 'that album has no tracks in the library');
    // Read the title off the RECORD rather than the seed: an `id` caller sent
    // no seed at all, and a track's own `album` tag can differ from its
    // siblings' on a badly tagged rip.
    return { songs, name: songs[0]?.album ?? seed?.album ?? null, artist: songs[0]?.artist ?? seed?.artist ?? null };
  }

  // getTopSongs is keyed by NAME, so an id has to be resolved to one first.
  let name = body.artist || seed?.artist || null;
  if (!name && body.id) {
    try { name = (await subsonic.getArtist(body.id))?.name ?? null; } catch { /* reported below */ }
  }
  // Named for what the caller actually sent: an `id` caller supplied no track,
  // and "not resolvable for this track" reads as a bug report about a track
  // that was never in the request.
  if (!name) throw fail(404, seed ? 'artist not resolvable for this track' : 'artist not found');

  // Always ask for the full cap rather than the caller's `limit`: blocked
  // tracks are dropped by the plan, and fetching only `limit` would let two
  // never-play entries silently shorten the block instead of the next two
  // tracks taking their place.
  let songs: BlockSong[] = [];
  try { songs = await subsonic.getTopSongs(name, { count: QUEUE_BLOCK_MAX_TRACKS }); } catch { /* fall through */ }
  if (!songs.length) {
    // getTopSongs is Last.fm-ranked and comes back EMPTY for an artist with no
    // coverage — which is most of a niche catalogue, i.e. exactly the libraries
    // #618 was measured on. Without this fallback the feature is dead there.
    try { songs = await subsonic.getRecentSongsByArtist(name, { albums: 5, count: QUEUE_BLOCK_MAX_TRACKS }); } catch { /* reported below */ }
  }
  if (!songs.length) throw fail(404, `nothing by "${name}" in the library`);
  return { songs, name, artist: name };
}

router.post(
  '/dj/queue-block',
  requireAdmin,
  operatorOnAir,
  // verbatim: every message in queueBlockSchema names its own field, so the
  // default dotted-path prefix would double the location — the same narrow
  // exception POST /library/blocklist/rules takes.
  validateBody(queueBlockSchema, { messages: 'verbatim' }),
  async (req, res) => {
    const body = req.body as QueueBlockBody;
    try {
      await library.load();
      const { songs, name, artist } = await resolveBlockSource(body);

      const label = blockLabel({ kind: body.kind, name, artist });
      const plan = planBlock<BlockSong>({
        kind: body.kind,
        songs,
        order: body.order,
        limit: body.kind === 'artist' ? (body.limit ?? QUEUE_BLOCK_ARTIST_LIMIT_DEFAULT) : body.kind === 'playlist' ? (body.limit ?? null) : null,
        // Matched against the SOURCE song, not a projection of it: the row
        // shape drops albumId/artistId, which would demote an album or artist
        // block to its normalised-name fallback (the same note toAdminRow
        // carries).
        hitOf: (song) => blocklist.hitOf(song),
      });

      if (!plan.tracks.length) {
        return res.status(409).json({
          error: plan.skipped.length
            ? `every track on "${label}" is on the never-play blocklist — unblock it first (Library → Tidy up → Blocked)`
            : `nothing playable in "${label}"`,
          skipped: plan.skipped,
        });
      }

      const blockId = randomUUID();
      const skipped = [...plan.skipped];
      let queued = 0;
      let queuePosition: number | null = null;
      for (const track of plan.tracks) {
        // The blocklist verdict is re-read at the push, not carried from the
        // plan: a seasonal rule can turn between the two, and push() is the
        // gate either way.
        const hit = blocklist.hitOf(track);
        const pos = await queue.push({
          track,
          requestedBy: 'studio',
          operator: true,
          allowDuplicate: true,
          block: { id: blockId, label, index: queued + 1, size: plan.tracks.length },
        });
        if (pos === -2) {
          skipped.push({
            title: track.title ?? null,
            artist: track.artist ?? null,
            reason: 'blocked',
            blockedBy: hit,
          });
          continue;
        }
        queued++;
        if (queuePosition == null) queuePosition = pos;
      }

      if (!queued) {
        return res.status(409).json({
          error: `every track on "${label}" was refused by the never-play blocklist`,
          skipped,
        });
      }

      // A late blocklist turn can make the real block shorter than the plan, so
      // the badge's denominator is re-stamped from what actually queued — the
      // indices are already the running count and stay contiguous.
      if (queued !== plan.tracks.length) {
        for (const item of queue.upcoming) {
          if (item.block?.id === blockId) item.block.size = queued;
        }
      }
      recordOperatorPress({ action: 'queue', block: { label, size: queued } });

      // Does the block run past the next show change? WARN ONLY (#1622 FR 4):
      // cutting it would contradict "an explicit operator action always fires",
      // and airing the incoming host's mic-pass between two tracks of one album
      // is the worse outcome — so the operator is told and decides. The handover
      // is what this warning is really about: runPickCycle (which airs the
      // mic-pass) only fires when `upcoming` is EMPTY, so a block spanning a
      // boundary holds a pending handoff until it drains, and a long enough one
      // outlives HANDOFF_MAX_AGE_MS.
      //
      // Measured AFTER the pushes, from the first block item's own air forecast
      // rather than from `now` or from the on-air track alone: the block queues
      // behind whatever was already in `upcoming`, and starting the clock too
      // early is the direction that reads as "this fits" when it does not. The
      // span is the PLAYABLE one (music/silence-trim.ts), never the tagged
      // duration — the same two rules resolveBoundaryCut follows.
      let runsPastShowChange: { at: string; show: string | null; bySec: number } | null = null;
      const head = queue.upcoming.find(i => i.block?.id === blockId);
      const totalSec = blockPlayableSec(plan.tracks, (song) => silenceTrim.playableSpanSec(song));
      const startsInSec = head ? queue.airForecastSec(head) : null;
      if (totalSec != null && startsInSec != null) {
        const startMs = Date.now() + Math.max(0, startsInSec) * 1000;
        const boundaryMs = nextShowBoundaryMs(startMs, totalSec);
        if (boundaryMs != null) {
          runsPastShowChange = {
            at: new Date(boundaryMs).toISOString(),
            show: settings.resolveActiveShow(new Date(boundaryMs))?.name ?? null,
            bySec: Math.round((startMs + totalSec * 1000 - boundaryMs) / 1000),
          };
        }
      }

      // ONE booth-log line for the whole press — push() stays silent for block
      // members precisely so this is what the operator reads back.
      queue.log('queued',
        `${body.kind === 'album' ? 'album' : body.kind === 'playlist' ? 'playlist' : 'artist block'}: ${label} — ${queued} track${queued === 1 ? '' : 's'}`
        + (skipped.length ? `, ${skipped.length} skipped (never-play)` : '')
        + (plan.truncated ? `, ${plan.truncated} over the ${QUEUE_BLOCK_MAX_TRACKS}-track limit` : '')
        + (runsPastShowChange ? `, running ${Math.round(runsPastShowChange.bySec / 60)}min past the next show change` : ''),
        { blockId, kind: body.kind, queued, skipped: skipped.length, truncated: plan.truncated });

      res.json({
        ok: true,
        kind: body.kind,
        blockId,
        label,
        queued,
        queuePosition,
        truncated: plan.truncated,
        skipped,
        runsPastShowChange,
      });
    } catch (err: any) {
      if (err?.status) return res.status(err.status).json({ error: err.message });
      queue.log('error', `/dj/queue-block failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /dj/queue/block/:blockId — cancel what remains of a queued block.
//
// The inverse of the one press that queued it: an operator who can put thirty
// tracks on air with one action must be able to take them off with one, and
// pulling twenty-nine rows by hand is the failure this prevents.
//
// PARTIAL SUCCESS IS THE NORMAL ANSWER, not an error — a track Liquidsoap has
// already taken out of dj_queue cannot be cancelled and plays out (that is what
// /dj/skip is for), and on a long block the head very often is exactly that. A
// 200 reporting `removed` and `kept` is honest; a 409 over one committed track
// would leave the operator doing it by hand anyway.
//
// Registration order is not load-bearing here, unlike the blocklist rule
// routes: DELETE /dj/queue/:trackId is ONE path segment and cannot match this
// two-segment path, so a block id can never be read as a track id. Kept beside
// the route that creates a block rather than beside the one it resembles.
// ---------------------------------------------------------------------------
router.delete('/dj/queue/block/:blockId', requireAdmin, operatorOnAir, async (req, res) => {
  try {
    const result = await queue.removeUpcomingBlock(req.params.blockId);
    if (!result.removed && !result.kept) {
      return res.status(404).json({ error: 'no queued tracks from that block' });
    }
    res.json({ removed: result.removed, kept: result.kept, label: result.label });
  } catch (err) {
    queue.log('error', `/dj/queue block cancel failed: ${err.message}`);
    res.status(502).json({ error: err.message });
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
