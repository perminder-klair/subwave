'use client';

// Enable and Run now act immediately; Save writes the skill file.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, LabelHTMLAttributes, ReactNode } from 'react';
import {
  Controller, useWatch,
  type Control, type DefaultValues, type FieldValues,
} from 'react-hook-form';
import type { z } from 'zod';
import { notify, errorMessage } from '../../../lib/notify';
import { useAdminAuth } from '../../../lib/adminAuth';
import {
  AdminResponseError,
  adminJson,
  adminResponse,
  useAdminMutation,
} from '../../../lib/admin-query';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { EditorDialog, EditorFooter } from '../../ui/editor-dialog';
import { SkeletonForm } from '@/components/ui/skeleton';
import { AlarmClock, AudioLines, MessagesSquare, type LucideIcon } from 'lucide-react';
import { Eyebrow } from '../ui';
import { TagField } from '../TagField';
import { API_BASE } from '../personas/constants';
import { initialsFor } from '../personas/helpers';
import { CONTEXT_FIELD_LABELS, CONTEXT_FIELDS_FALLBACK, splitContext } from './contextFields';
import type { ContextField } from '@/lib/schemas.generated';
import {
  SKILL_TAG_RE,
  TAGS_PER_SKILL_LIMIT,
  skillCreateSchema,
  skillFileSchema,
  ttsVoiceSlotSchema,
  withSkillVoice,
  type SkillVoiceSlot,
} from '@/lib/schemas.generated';
import { skillSubmitUrl } from '../../../lib/repo';
import { useZodForm, applyServerFieldErrors, fieldAria } from '@/lib/form';
import { TextField, TextareaField } from '@/lib/form-fields';
import { Switch } from '@/components/ui/switch';
import { EngineVoiceFields, ENGINE_UNAVAILABLE, type EngineVoiceData } from '../tts/EngineVoiceFields';
import { useSettingsQuery } from '../settings/queries';
import PendingToolReview from './PendingToolReview';
import {
  skillKeys,
  useSkillFileQuery,
  writeInstalledSkills,
  type SkillConfigField,
  type SkillDefaults,
  type SkillFileResponse,
  type SkillLike,
  type SkillsResponse,
} from './queries';

/** One switch of the editor, drawn as a key: its icon and name, the switch,
 *  and a line on what on and off mean. Lit while on. */
function OptionKey({
  on, icon: Icon, title, control, labelProps, children,
}: {
  on: boolean;
  icon: LucideIcon;
  title: string;
  control: ReactNode;
  labelProps: LabelHTMLAttributes<HTMLLabelElement>;
  children: ReactNode;
}) {
  return (
    <div className={'grid content-start gap-2 border p-3.5 transition-colors ' + (on ? 'border-vermilion bg-[var(--accent-soft)]' : 'border-ink/25')}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <Icon className={'size-4 flex-none ' + (on ? 'text-vermilion' : 'text-muted')} strokeWidth={1.5} aria-hidden />
          <label {...labelProps} className="cursor-pointer truncate text-[11px] font-bold tracking-[0.16em] text-ink uppercase">{title}</label>
        </span>
        {control}
      </div>
      <p className="text-[12px] leading-snug text-muted">{children}</p>
    </div>
  );
}

// Only what this modal needs from GET /dj/skills.
export type { SkillLike } from './queries';

// `skills: null` is the "all skills" sentinel.
export interface PersonaLite {
  id: string;
  name: string;
  /** Shown on the DJ's card in the assignment list. */
  tagline?: string;
  /** The persona has an avatar on file (served from /persona-avatar/:id). */
  avatar?: boolean;
  skills: string[] | null;
}

interface SkillEditModalProps {
  mode: 'create' | 'edit';
  skill?: SkillLike;                 // required in edit mode
  personas?: PersonaLite[];          // roster for the DJ assignment checklist
  tagSuggestions?: string[];         // tags already used elsewhere in the catalog
  onClose: () => void;
}

const COOLDOWN_PRESETS = ['15m', '25m', '45m', '1h', '6h'];
// Timers an operator reaches for, one press each. The field stays free text.
const CRON_PRESETS: { cron: string; label: string }[] = [
  { cron: '0 * * * *', label: 'top of the hour' },
  { cron: '*/30 * * * *', label: 'every 30 min' },
  { cron: '0 9 * * *', label: 'daily at 09:00' },
  { cron: '0 8 * * 1-5', label: 'weekdays at 08:00' },
  { cron: '0 18 * * 5', label: 'Fridays at 18:00' },
];

// The RHF-bound shape of the SKILL.md fields. `name` is create-only. `config`
// (the skill's own declared knobs) stays out: runtime data from the skill's
// tool.mjs, validated by the controller, so it keeps its own useState.
interface SkillFormValues {
  name?: string;
  label: string;
  cooldown: string;
  cron: string;
  cronOnly: boolean;
  cohosts: boolean;
  context: string[];
  tags: string[];
  brief: string;
  window: 'any' | 'commute';
  requiresKey: string;
  voice: SkillVoiceSlot | null;
}

// The persona voice slot, the one home of the per-engine voice rules, behind
// the skill's override posture. The controller's routes compose the same two
// pieces (schemas/skill-server.ts).
const voiceSlot = ttsVoiceSlotSchema('voice');
// What the Voice switch turns on: the floor engine, on its built-in voice.
const NEW_SKILL_VOICE: SkillVoiceSlot = { engine: 'piper', voice: '', cloudProvider: 'openai' };

// The skill's current knob values as form strings.
function configValues(j: SkillFileResponse): Record<string, string> {
  return Object.fromEntries(
    Object.entries(j.config || {}).map(([k, v]) => [k, v == null ? '' : String(v)]),
  );
}

// Comparison key for `config`, the one file field outside the RHF form. An
// unset knob is ABSENT, so typing into an empty field and clearing it again
// must not read as an unsaved change.
function configKey(config: Record<string, string>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(config)
        .map(([k, v]) => [k, (v || '').trim()] as const)
        .filter(([, v]) => v)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

// GET /dj/skills/:kind/file -> the RHF defaultValues shape. Shared by the load
// effect and Reset to default.
function fileToFormValues(j: SkillFileResponse) {
  return {
    label: j.label || '',
    cooldown: j.cooldown || '',
    cron: j.cron || '',
    cronOnly: !!j.cronOnly,
    cohosts: !!j.cohosts,
    context: splitContext(j.context),
    window: (j.window === 'commute' ? 'commute' : 'any') as 'any' | 'commute',
    tags: Array.isArray(j.tags) ? j.tags : [],
    brief: j.brief || '',
    requiresKey: j.requiresKey || '',
    // The controller sends the override already normalised (normalizeSkillVoice).
    voice: j.voice?.engine ? { ...j.voice } : null,
  };
}

// Width of a number field in SKILL SETTINGS: wide enough for its label and a
// two-line hint, so a row of fields keeps one rhythm.
const NUMBER_FIELD_WIDTH = 170;

function titleCase(slug: string): string {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

export default function SkillEditModal({ mode, skill, personas, tagSuggestions, onClose }: SkillEditModalProps) {
  const { adminFetch } = useAdminAuth();

  const isEdit = mode === 'edit';
  // File id for GET/PUT: kind (built-in) or slug (custom). Toggle/run/delete
  // key off the skill name instead.
  const fileId = skill ? (skill.kind || skill.name) : '';
  const fileQuery = useSkillFileQuery(adminFetch, fileId, isEdit);

  const [loaded, setLoaded] = useState(!isEdit);   // create starts ready
  const [kind, setKind] = useState(skill?.kind || skill?.name || '');
  const [custom, setCustom] = useState(mode === 'create' ? true : !!skill?.custom);
  const [configFields, setConfigFields] = useState<SkillConfigField[]>([]);
  const [hasTool, setHasTool] = useState(false);
  const [toolPending, setToolPending] = useState(false);
  const [cronInvalid, setCronInvalid] = useState(false);
  const [knownContext, setKnownContext] = useState<string[]>(CONTEXT_FIELDS_FALLBACK);

  // The skill's own declared knobs, resolved by the controller's loader. Not
  // part of the shared schema, so it keeps its own state + dirty snapshot.
  const [config, setConfig] = useState<Record<string, string>>({});
  const [configSnapshot, setConfigSnapshot] = useState<string>(() => configKey({}));

  // Seeded from the roster at mount; saved via PUT /dj/skills/:slug/personas
  // after the file save.
  const roster = personas || [];
  const initialAssigned = () => (skill
    ? roster.filter(p => p.skills === null || p.skills.includes(skill.name)).map(p => p.id)
    : []);
  const [assigned, setAssigned] = useState<string[]>(initialAssigned);
  const [assignSnapshot, setAssignSnapshot] = useState<string>(() => JSON.stringify([...initialAssigned()].sort()));

  const [enabled, setEnabled] = useState(!!skill?.enabled);
  const [busy, setBusy] = useState(false);          // saving / creating
  const [acting, setActing] = useState(false);      // toggle / run in flight
  const [flash, setFlash] = useState<string | null>(null);
  // Voice lists for the skill-voice picker (EngineVoiceFields), from the one
  // redacted /settings read the skills page already holds. A failure leaves
  // the engine picker usable with empty lists.
  const settingsQuery = useSettingsQuery<EngineVoiceData>({ adminFetch, enabled: true });
  const voiceData = settingsQuery.data ?? null;
  const [confirmDelete, setConfirmDelete] = useState(false);  // delete confirm dialog
  const [defaults, setDefaults] = useState<SkillDefaults | null>(null); // built-in shipped defaults

  const requestClose = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  // The same schema the controller runs, so a bad cooldown is caught at the
  // input. Declared as the widened ZodType rather than the create/edit union:
  // several fields are z.preprocess-wrapped, so the union's input collapses.
  const schema: z.ZodType<FieldValues, FieldValues> = useMemo(
    () => withSkillVoice(mode === 'create' ? skillCreateSchema : skillFileSchema(custom), voiceSlot),
    [mode, custom],
  );

  const form = useZodForm(
    schema,
    (mode === 'create'
      ? { name: '', label: '', cooldown: '', cron: '', cronOnly: false, cohosts: false, context: [], tags: [], brief: '', window: 'any', requiresKey: '', voice: null }
      : { label: '', cooldown: '', cron: '', cronOnly: false, cohosts: false, context: [], tags: [], brief: '', window: 'any', requiresKey: '', voice: null }
    ) as DefaultValues<z.input<typeof schema>>,
  );
  const control = form.control as unknown as Control<SkillFormValues>;
  const uid = useId();
  const fileHydratedRef = useRef(false);
  const fileErrorRef = useRef<unknown>(null);

  const applyFile = useCallback((j: SkillFileResponse) => {
    form.reset(fileToFormValues(j) as DefaultValues<z.input<typeof schema>>);
    const cfg = configValues(j);
    setConfig(cfg);
    setConfigSnapshot(configKey(cfg));
    setKind(j.kind || fileId);
    setCustom(!!j.custom);
    setConfigFields(Array.isArray(j.configFields) ? j.configFields : []);
    setHasTool(!!j.hasTool);
    setToolPending(!!j.toolPending);
    setCronInvalid(!!j.cronInvalid);
    setDefaults(j.defaults || null);
    setKnownContext(
      Array.isArray(j.knownContextFields) && j.knownContextFields.length
        ? j.knownContextFields
        : CONTEXT_FIELDS_FALLBACK,
    );
    setLoaded(true);
  }, [fileId, form]);

  useEffect(() => {
    if (!isEdit || !fileQuery.data || fileHydratedRef.current) return;
    fileHydratedRef.current = true;
    applyFile(fileQuery.data);
  }, [applyFile, fileQuery.data, isEdit]);

  useEffect(() => {
    if (!isEdit || !fileQuery.error || fileErrorRef.current === fileQuery.error) return;
    fileErrorRef.current = fileQuery.error;
    notify.err(`Couldn't load skill: ${errorMessage(fileQuery.error)}`);
    requestClose();
  }, [fileQuery.error, isEdit, requestClose]);

  // `custom` can flip after mount (the file GET corrects the list row's guess),
  // swapping `schema`. RHF picks up the new resolver on the next render but
  // won't re-run it against already-computed error state.
  useEffect(() => {
    void form.trigger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema]);

  const flashFor = (msg: string) => {
    setFlash(msg);
    window.setTimeout(() => setFlash(cur => (cur === msg ? null : cur)), 2000);
  };

  // Escape-to-close and scroll-lock come from EditorDialog (Radix). No manual
  // key listener, so the nested delete confirm gets Escape first.

  const assignDirty = isEdit && JSON.stringify([...assigned].sort()) !== assignSnapshot;
  const configDirty = configKey(config) !== configSnapshot;
  const dirty = loaded && (form.formState.isDirty || configDirty || assignDirty);

  const canSave = loaded && form.formState.isValid && !busy;
  // Every field has its own inline error slot. `requiresKey` is the exception:
  // a hidden passthrough with no rendered control, so a bad disk-authored value
  // has nowhere else to surface.
  const FIELDS_WITH_INLINE_ERRORS = ['name', 'label', 'cooldown', 'cron', 'cronOnly', 'cohosts', 'context', 'tags', 'window', 'brief', 'voice'];
  const blockingIssue = (() => {
    const entry = Object.entries(form.formState.errors).find(
      ([key, err]) => err && !FIELDS_WITH_INLINE_ERRORS.includes(key),
    );
    if (!entry) return null;
    const [field, err] = entry;
    return err?.message ? `${field}: ${err.message}` : null;
  })();

  const labelValue = (useWatch({ control, name: 'label' }) as string | undefined) || '';
  const nameValue = (useWatch({ control, name: 'name' }) as string | undefined) || '';
  const briefValue = (useWatch({ control, name: 'brief' }) as string | undefined) || '';
  const cooldownValue = (useWatch({ control, name: 'cooldown' }) as string | undefined) || '';
  const contextValue = (useWatch({ control, name: 'context' }) as string[] | undefined) || [];
  const windowValue = (useWatch({ control, name: 'window' }) as 'any' | 'commute' | undefined) || 'any';
  const cohostsValue = !!useWatch({ control, name: 'cohosts' });
  const displayName = labelValue || (isEdit ? titleCase(kind) : (nameValue ? titleCase(nameValue) : 'New skill'));

  const saveMutation = useAdminMutation<SkillsResponse, {
    path: string;
    method: 'POST' | 'PUT';
    body: Record<string, unknown>;
    fileId: string | null;
  }>({
    adminFetch,
    request: ({ path, method, body }, fetcher) => adminJson(fetcher, path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    onDone: async (response, vars, client) => {
      writeInstalledSkills(client, response);
      if (vars.fileId) {
        await client.invalidateQueries({
          queryKey: skillKeys.file(vars.fileId), exact: true, refetchType: 'active',
        });
        // The modal hydrates the file once. If the authoritative read failed,
        // don't leave its older payload for a quick reopen to consume.
        if (client.getQueryState(skillKeys.file(vars.fileId))?.status === 'error') {
          client.removeQueries({ queryKey: skillKeys.file(vars.fileId), exact: true });
        }
      }
    },
    toastOnError: false,
  });
  const rosterMutation = useAdminMutation<unknown, { slug: string; personaIds: string[] }>({
    adminFetch,
    request: ({ slug, personaIds }, fetcher) => adminJson(
      fetcher,
      `/dj/skills/${encodeURIComponent(slug)}/personas`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personaIds }),
      },
    ),
    // The assignment endpoint returns only a roster receipt; never put that
    // partial response in the redacted settings cache.
    onDone: async (_response, _vars, client) => {
      await client.invalidateQueries({ queryKey: skillKeys.roster(), exact: true });
    },
    toastOnError: false,
  });
  const toggleMutation = useAdminMutation<SkillsResponse, { name: string; on: boolean }>({
    adminFetch,
    request: (vars, fetcher) => adminJson(fetcher, '/dj/skill-toggle', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(vars),
    }),
    onDone: (response, _vars, client) => writeInstalledSkills(client, response),
    toastOnError: false,
  });
  const removeMutation = useAdminMutation<SkillsResponse, { name: string }>({
    adminFetch,
    request: ({ name }, fetcher) => adminJson(
      fetcher, `/dj/skills/${encodeURIComponent(name)}`, { method: 'DELETE' },
    ),
    onDone: (response, vars, client) => {
      writeInstalledSkills(client, response);
      client.removeQueries({ queryKey: skillKeys.file(vars.name), exact: true });
    },
    toastOnError: false,
  });
  const resetMutation = useAdminMutation<SkillsResponse, { fileId: string }>({
    adminFetch,
    request: ({ fileId: id }, fetcher) => adminJson(
      fetcher, `/dj/skills/${encodeURIComponent(id)}/reset`, { method: 'POST' },
    ),
    onDone: async (response, vars, client) => {
      writeInstalledSkills(client, response);
      await client.invalidateQueries({
        queryKey: skillKeys.file(vars.fileId), exact: true, refetchType: 'none',
      });
    },
    toastOnError: false,
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setBusy(true);
    try {
      // `requiresKey` (and `window` for a custom skill) ride along in `values`
      // only when the schema in force declares them.
      const body: Record<string, unknown> = { ...values };
      // Always sent when the skill declares knobs, so clearing a field clears
      // the frontmatter line; omitted for a skill with none, which the controller
      // reads as "leave whatever is on disk".
      if (configFields.length) {
        body.config = Object.fromEntries(
          configFields.map(f => [f.key, (config[f.key] || '').trim()]),
        );
      }

      await saveMutation.mutateAsync({
        path: mode === 'create' ? '/dj/skills' : `/dj/skills/${encodeURIComponent(fileId)}/file`,
        method: mode === 'create' ? 'POST' : 'PUT',
        body,
        fileId: mode === 'create' ? null : fileId,
      });

      if (mode === 'create') {
        notify.ok(`Created "${values.name}" — disabled until you enable it`);
        onClose();
      } else {
        form.reset(values as DefaultValues<z.input<typeof schema>>);   // edits are now the saved baseline
        setConfigSnapshot(configKey(config));
        // A separate resource (personas[].skills): the file save already stood,
        // so a failure here reports on its own.
        if (assignDirty && skill) {
          try {
            await rosterMutation.mutateAsync({ slug: skill.name, personaIds: assigned });
            setAssignSnapshot(JSON.stringify([...assigned].sort()));
          } catch (e) {
            notify.err(`Skill saved, but updating DJ assignments failed: ${errorMessage(e)}`);
          }
        }
        flashFor('SAVED TO BOOTH');
      }
    } catch (e) {
      if (e instanceof AdminResponseError) applyServerFieldErrors(form, e.body.fieldErrors);
      notify.err(`${mode === 'create' ? 'Create' : 'Save'} failed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  });

  const toggleEnabled = async () => {
    if (!isEdit || !skill) return;
    setActing(true);
    const next = !enabled;
    try {
      await toggleMutation.mutateAsync({ name: skill.name, on: next });
      setEnabled(next);
      flashFor(next ? 'ON AIR' : 'OFF AIR');
    } catch (e) {
      notify.err(`Toggle failed: ${errorMessage(e)}`);
    } finally { setActing(false); }
  };

  const run = async () => {
    if (!isEdit || !skill) return;
    setActing(true);
    try {
      const r = await adminResponse(adminFetch, '/dj/skill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: skill.name }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        spoken?: string | null; aired?: boolean; queued?: boolean; deferred?: boolean;
        reason?: string | null; error?: string;
      };
      // The skill can run and decide it has nothing usable to speak from: a 200
      // with `aired: false` (#1412).
      if (j.queued && j.deferred) {
        flashFor('QUEUED FOR BREAK');
        if (j.spoken) notify.ok(`Queued for the next break: “${j.spoken}”`);
      } else if (j.aired === false) {
        flashFor('STOOD DOWN');
        notify.info(`${skill.name} stayed silent — ${j.reason || 'nothing usable to speak from'}`);
      } else {
        flashFor('QUEUED TO BOOTH');
        if (j.spoken) notify.ok(`On air: “${j.spoken}”`);
      }
    } catch (e) {
      notify.err(`Run failed: ${errorMessage(e)}`);
    } finally { setActing(false); }
  };

  // Deletes the whole state/skills/<slug>/ folder.
  const remove = async () => {
    if (!isEdit || !skill) return;
    setConfirmDelete(false);
    setActing(true);
    try {
      await removeMutation.mutateAsync({ name: skill.name });
      notify.ok(`Deleted “${skill.name}”`);
      onClose();
    } catch (e) {
      notify.err(`Delete failed: ${errorMessage(e)}`);
      setActing(false);
    }
  };

  // adminFetch + blob because a plain <a href> can't carry the Basic-auth header.
  const exportZip = async () => {
    try {
      // admin-query-imperative: skill-export
      const r = await adminResponse(adminFetch, `/dj/skills/${encodeURIComponent(fileId)}/export`);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileId}-skill.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify.err(`Export failed: ${errorMessage(e)}`);
    }
  };

  // Opens the prefilled add-skill Issue Form on GitHub. Tool-less custom skills
  // only.
  const shareToCommunity = () => {
    const url = skillSubmitUrl({
      'skill-name': kind,
      label: labelValue,
      brief: briefValue,
      cooldown: cooldownValue,
      context: contextValue.join(', '),
      window: windowValue === 'commute' ? 'commute' : '',
      cohosts: cohostsValue ? 'true' : '',
      // The form's feed fields are plain inputs, which GitHub prefills by id.
      feed: config.feed,
      'feed-max-items': config.feedMaxItems,
    });
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Server-side and immediate: the POST overwrites BOTH the SKILL.md and the
  // tool.mjs from the image template, which an in-form repopulate could not do.
  const resetToDefault = async () => {
    if (custom || !isEdit || busy) return;
    setBusy(true);
    try {
      await resetMutation.mutateAsync({ fileId });
      const refreshed = await fileQuery.refetch();
      if (refreshed.data) applyFile(refreshed.data);
      flashFor('RESET TO SHIPPED DEFAULT');
      notify.ok(`Reset “${kind}” to default`);
    } catch (e) {
      notify.err(`Reset failed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const trans = 'all .12s cubic-bezier(.2,.7,.2,1)';

  const presetStyle = (active: boolean, i: number): CSSProperties => ({
    padding: '9px 16px', cursor: 'pointer', fontSize: 10, fontWeight: 700, letterSpacing: '0.18em',
    textTransform: 'uppercase', fontVariantNumeric: 'tabular-nums', transition: trans,
    border: '1px solid var(--ink)', marginLeft: i === 0 ? 0 : -1,
    background: active ? 'var(--ink)' : 'transparent', color: active ? 'var(--bg)' : 'var(--ink)',
  });
  const chipStyle = (on: boolean): CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', gap: 10, padding: '9px 14px', cursor: 'pointer',
    userSelect: 'none', whiteSpace: 'nowrap', fontSize: 13, letterSpacing: '0.01em', transition: trans,
    border: `1px solid ${on ? 'var(--ink)' : 'color-mix(in oklab, var(--ink) 22%, transparent)'}`,
    background: on ? 'var(--ink)' : 'transparent', color: on ? 'var(--bg)' : 'var(--muted)',
    fontWeight: on ? 600 : 500,
  });
  const markStyle = (on: boolean): CSSProperties => ({
    width: 9, height: 9, flex: 'none', transition: trans,
    background: on ? 'var(--accent)' : 'transparent',
    border: `1px solid ${on ? 'var(--accent)' : 'color-mix(in oklab, var(--ink) 35%, transparent)'}`,
  });
  const inputBase: CSSProperties = {
    border: '1px solid var(--color-input)', background: 'var(--color-field)', color: 'var(--ink)',
  };

  const headerTitle = (
    <Eyebrow className="text-vermilion">{isEdit ? 'Edit skill' : 'New skill'}</Eyebrow>
  );
  const headerSub = (
    <span className="caption truncate">{custom ? 'custom segment' : 'built-in segment'}</span>
  );
  // Sized down on a phone (52x26): the one footer control that can't collapse
  // into the overflow menu.
  const airToggle = isEdit ? (
    <div
      onClick={() => { if (!acting) toggleEnabled(); }}
      title={enabled ? 'On air — click to take off air' : 'Off air — click to put on air'}
      role="switch"
      aria-checked={enabled}
      aria-label="On air"
      className="relative h-[26px] w-[52px] flex-none border border-ink transition-colors sm:h-[30px] sm:w-[62px]"
      style={{ cursor: acting ? 'wait' : 'pointer', background: enabled ? 'var(--ink)' : 'transparent', opacity: acting ? 0.6 : 1 }}
    >
      <div
        className={`absolute top-[2px] left-[2px] size-[20px] transition-transform duration-200 sm:size-[24px] ${
          enabled ? 'translate-x-[26px] sm:translate-x-[32px]' : 'translate-x-0'
        }`}
        style={{ background: enabled ? 'var(--bg)' : 'var(--ink)' }}
      />
    </div>
  ) : null;

  const footer = (
    <EditorFooter
      status={(dirty || flash || blockingIssue) ? (
        <>
          {blockingIssue && (
            <span role="alert" style={{ fontSize: 11, color: 'var(--accent)', letterSpacing: '0.02em', fontWeight: 600 }}>
              {blockingIssue}
            </span>
          )}
          {dirty && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 10, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--accent)', fontWeight: 700 }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)' }} />UNSAVED EDITS
            </span>
          )}
          {flash && (
            <span className="v3-blink" style={{ fontSize: 10, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--accent)', fontWeight: 700 }}>✓ {flash}</span>
          )}
        </>
      ) : null}
      extra={airToggle}
      actions={[
        {
          id: 'run',
          label: '▸ Run now',
          tone: 'accent',
          onClick: run,
          disabled: acting,
          hidden: !isEdit,
        },
        {
          id: 'export',
          label: '↓ Export',
          onClick: exportZip,
          title: 'Download this skill as a .zip (SKILL.md + tool.mjs)',
          hidden: !isEdit,
        },
        {
          id: 'delete',
          label: 'Delete',
          tone: 'danger',
          onClick: () => setConfirmDelete(true),
          disabled: acting,
          hidden: !(isEdit && custom),
        },
        {
          id: 'share',
          label: '↗ Share to community',
          onClick: shareToCommunity,
          title: 'Open a prefilled GitHub issue to share this skill with the community',
          hidden: !(isEdit && custom && !hasTool && !toolPending),
        },
      ]}
      primary={[
        { id: 'close', label: 'Close', onClick: requestClose, disabled: busy },
        {
          id: 'save',
          label: busy
            ? (mode === 'create' ? 'Creating…' : 'Saving…')
            : (mode === 'create' ? 'Create' : 'Save'),
          tone: 'solid',
          onClick: () => { void onSubmit(); },
          disabled: !canSave,
        },
      ]}
    />
  );

  return (
    <EditorDialog
      open
      onOpenChange={(o) => { if (!o) requestClose(); }}
      busy={busy}
      title={headerTitle}
      sub={headerSub}
      footer={footer}
      className="sw-seg"
    >
      {!loaded ? (
        <SkeletonForm fields={4} />
      ) : (
        <div style={{ opacity: isEdit && !enabled ? 0.6 : 1, transition: 'opacity .2s ease' }}>

            <div className="sw-section">
              <TextField
                control={control}
                name="label"
                label="Skill name"
                placeholder={displayName}
              />
              {mode === 'create' && (
                <Controller
                  control={control}
                  name="name"
                  render={({ field, fieldState }) => {
                    const baseId = `${uid}-name`;
                    const aria = fieldAria(baseId, fieldState.error);
                    return (
                      <>
                        <label
                          {...aria.labelProps}
                          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 14 }}
                        >
                          <span style={{ fontSize: 10, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 700 }}>SLUG</span>
                          <input
                            {...aria.controlProps}
                            value={field.value || ''}
                            onChange={e => field.onChange(e.target.value.toLowerCase())}
                            onBlur={field.onBlur}
                            ref={field.ref}
                            placeholder="moon-phase"
                            style={{ ...inputBase, padding: '8px 12px', fontSize: 13, fontWeight: 700, letterSpacing: '0.04em', width: 200, maxWidth: '100%', borderColor: fieldState.error ? 'var(--accent)' : 'var(--color-input)' }}
                          />
                        </label>
                        {fieldState.error && (
                          <div {...aria.errorProps} role="alert" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 8, letterSpacing: '0.01em' }}>
                            {fieldState.error.message}
                          </div>
                        )}
                      </>
                    );
                  }}
                />
              )}
            </div>

            {/* When it airs: the gap it keeps, and a clock it can also fire on. */}
            <div className="sw-section">
              <div className="sw-head">WHEN IT AIRS</div>
              <div className="mt-4 grid gap-4 lg:grid-cols-2 lg:gap-8">
                <div className="grid content-start gap-2.5 border border-ink/25 p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[10px] font-bold tracking-[0.2em] text-ink uppercase">Cooldown</span>
                    <span className="text-[11px] text-muted">the least time between two airings</span>
                  </div>
                  <Controller
                    control={control}
                    name="cooldown"
                    render={({ field }) => (
                      <div role="group" aria-label="Cooldown presets" style={{ display: 'flex', flexWrap: 'wrap' }}>
                        {COOLDOWN_PRESETS.map((v, i) => (
                          <button key={v} type="button" aria-pressed={field.value === v} onClick={() => field.onChange(v)} style={presetStyle(field.value === v, i)}>{v}</button>
                        ))}
                      </div>
                    )}
                  />
                  <div className="flex items-start gap-3">
                    <TextField
                      control={control}
                      name="cooldown"
                      label="Cooldown"
                      placeholder="45m"
                      className="w-28 flex-none [&_[data-slot=field-label]]:sr-only"
                    />
                    <span className="pt-3 text-[12px] leading-snug text-muted">
                      or type one: <code>45m</code>, <code>6h</code>, <code>2d</code>, or minutes as a bare number.
                    </span>
                  </div>
                </div>

                <div className="grid content-start gap-2.5 border border-ink/25 p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[10px] font-bold tracking-[0.2em] text-ink uppercase">Timer</span>
                    <span className="text-[11px] text-muted">optional: also fire on a clock</span>
                  </div>
                  <Controller
                    control={control}
                    name="cron"
                    render={({ field }) => (
                      <div role="group" aria-label="Timer presets" className="flex flex-wrap gap-1.5">
                        {CRON_PRESETS.map(preset => {
                          const on = (field.value || '').trim() === preset.cron;
                          return (
                            <button
                              key={preset.cron}
                              type="button"
                              aria-pressed={on}
                              title={preset.cron}
                              onClick={() => field.onChange(on ? '' : preset.cron)}
                              className={
                                on
                                  ? 'border border-ink bg-ink px-2 py-1 text-[11px] font-semibold text-bg'
                                  : 'border border-ink/30 px-2 py-1 text-[11px] text-muted transition-colors hover:border-ink hover:text-ink'
                              }
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  />
                  <div className="flex items-start gap-3">
                    <TextField
                      control={control}
                      name="cron"
                      label="Cron expression"
                      placeholder="0 * * * *"
                      className="w-44 flex-none font-mono [&_[data-slot=field-label]]:sr-only"
                    />
                    <span className="pt-3 text-[12px] leading-snug text-muted">
                      five cron fields, station time. Blank leaves it to the cooldown.
                    </span>
                  </div>
                  {cronInvalid && (
                    <div className="text-[12px] leading-snug text-[var(--danger)]">
                      This skill&apos;s SKILL.md carries a cron expression the scheduler can&apos;t run, so no timer is registered for it. Fix or clear the field to save.
                    </div>
                  )}
                  <details className="text-[12px] leading-snug text-muted">
                    <summary className="cursor-pointer text-[10px] font-bold tracking-[0.16em] uppercase hover:text-ink">What a timer skips, and what still stops it</summary>
                    <p className="mt-2 max-w-[70ch]">
                      A timer runs the skill at once, past the frequency floor and the cooldown.
                      Unlike Run now, it still stands down when the station voice is off, a
                      programme is on air, nobody is listening, the daily token budget is spent,
                      or the skill is off or not assigned to the on-air DJ. A leading seconds
                      field is accepted too.
                    </p>
                  </details>
                </div>
              </div>
            </div>

            {/* How it airs: three switches, each a key that lights when on. The
                voice override is ignored by a co-hosted discussion, where each
                line speaks in its roster persona's own voice. */}
            <div className="sw-section">
              <div className="sw-head">HOW IT AIRS</div>
              <div className="mt-4 grid gap-3 md:grid-cols-3">
                <Controller
                  control={control}
                  name="cronOnly"
                  render={({ field }) => {
                    const aria = fieldAria(`${uid}-cron-only`);
                    return (
                      <OptionKey
                        on={!!field.value}
                        icon={AlarmClock}
                        title="Only on the timer"
                        labelProps={aria.labelProps}
                        control={(
                          <Switch
                            {...aria.controlProps}
                            checked={!!field.value}
                            onCheckedChange={field.onChange}
                            onBlur={field.onBlur}
                            ref={field.ref}
                          />
                        )}
                      >
                        Off, the DJ can also pick it between tracks. On, it never airs at any
                        other time: for a skill written around one moment.
                      </OptionKey>
                    );
                  }}
                />
                <Controller
                  control={control}
                  name="cohosts"
                  render={({ field }) => {
                    const aria = fieldAria(`${uid}-cohosts`);
                    return (
                      <OptionKey
                        on={!!field.value}
                        icon={MessagesSquare}
                        title="Co-hosted discussion"
                        labelProps={aria.labelProps}
                        control={(
                          <Switch
                            {...aria.controlProps}
                            checked={!!field.value}
                            onCheckedChange={field.onChange}
                            onBlur={field.onBlur}
                            ref={field.ref}
                          />
                        )}
                      >
                        The show&apos;s host and guests speak in their own voices. Add a Special Guest directive below to invite a persona to this segment.
                      </OptionKey>
                    );
                  }}
                />
                <Controller
                  control={control}
                  name="voice"
                  render={({ field }) => {
                    const aria = fieldAria(`${uid}-voice`);
                    const slot = field.value as SkillVoiceSlot | null;
                    return (
                      <OptionKey
                        on={!!slot}
                        icon={AudioLines}
                        title="Its own voice"
                        labelProps={aria.labelProps}
                        control={(
                          <Switch
                            {...aria.controlProps}
                            checked={!!slot}
                            onCheckedChange={on => field.onChange(on ? { ...NEW_SKILL_VOICE } : null)}
                            onBlur={field.onBlur}
                            ref={field.ref}
                          />
                        )}
                      >
                        Off, it airs in the on-air DJ&apos;s voice. On, it keeps an engine and
                        voice of its own.
                        {cohostsValue && slot ? ' Ignored while it is co-hosted.' : ''}
                      </OptionKey>
                    );
                  }}
                />
              </div>
              <Controller
                control={control}
                name="voice"
                render={({ field, fieldState }) => {
                  const slot = field.value as SkillVoiceSlot | null;
                  return (
                    <>
                      {!!slot && (
                        <div className="mt-4 max-w-[620px] border-l-2 border-vermilion pl-4">
                          <EngineVoiceFields
                            value={slot}
                            onChange={patch => field.onChange({ ...slot, ...patch })}
                            data={voiceData}
                            adminFetch={adminFetch}
                            unavailableNote={engine => (
                              <>{ENGINE_UNAVAILABLE[engine]} This skill would be read by the station&apos;s
                                fallback or default engine until it&apos;s up.</>
                            )}
                            previewHint={<>
                              A short sample in this skill&apos;s voice. Where an engine lists no
                              voices (remote, or a server that advertises none), type the id in.
                            </>}
                          />
                        </div>
                      )}
                      {fieldState.error && (
                        <div role="alert" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 12 }}>
                          {fieldState.error.message}
                        </div>
                      )}
                    </>
                  );
                }}
              />
            </div>

            <section className="sw-section" aria-labelledby={`${uid}-special-guest-heading`}>
              <h3 id={`${uid}-special-guest-heading`} style={{ ...sectionLabel, margin: 0 }}>SPECIAL GUEST</h3>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12, lineHeight: 1.6, maxWidth: '72ch' }}>
                <p className="mt-0 mb-2">Enable Co-Hosted Discussion, then add this line on its own in the skill prompt, using an existing persona&apos;s exact name:</p>
                <code className="block break-words text-ink">{'Special guest: <Full Persona Name>'}</code>
                <p className="mb-2">Describe their role in the rest of the prompt. For a fixed structure, use numbered steps starting with Host, Special guest or a participant’s name. Adding a fifth host-reaction step adds a fifth turn. Discussions support up to 16 turns. The guest joins the current host and scheduled guests for this segment only, including during a solo show.</p>
                <p className="mb-0">A name mentioned elsewhere does not invite anyone. If no persona matches, or more than one matches, the skill stays silent. For random or dynamic guests, an explicit participant list from <code>tool.mjs</code> takes precedence.</p>
              </div>
            </section>

            {/* Window — custom skills only (built-in window isn't editable) */}
            {custom && (
              <div className="sw-section">
                <Controller
                  control={control}
                  name="window"
                  render={({ field, fieldState }) => {
                    const baseId = `${uid}-window`;
                    const aria = fieldAria(baseId, fieldState.error);
                    return (
                      <>
                        <div {...aria.labelledByProps} className="sw-head">WHEN IT CAN AIR</div>
                        <div {...aria.groupProps} style={{ display: 'flex', flexWrap: 'wrap', marginTop: 16 }}>
                          {([['any', 'ANY TIME'], ['commute', 'COMMUTE ONLY']] as const).map(([w, lbl], i) => (
                            <button key={w} type="button" onClick={() => field.onChange(w)} style={presetStyle(field.value === w, i)}>{lbl}</button>
                          ))}
                        </div>
                        {fieldState.error && (
                          <div {...aria.errorProps} role="alert" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 12 }}>
                            {fieldState.error.message}
                          </div>
                        )}
                        <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>Commute-only restricts this segment to the morning and evening commute hours.</div>
                      </>
                    );
                  }}
                />
              </div>
            )}

            {configFields.length > 0 && (
              <div className="sw-section">
                <div className="sw-head">SKILL SETTINGS</div>
                {/* Top-aligned: each field is label, input, then an optional hint, so
                    aligning the tops lines the labels and the inputs up across a row
                    whatever hint hangs under a neighbour. A number field has a fixed
                    width its hint wraps inside, instead of stretching to the hint. */}
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap', marginTop: 16 }}>
                  {configFields.map(f => (
                    <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: f.type === 'number' ? `0 0 ${NUMBER_FIELD_WIDTH}px` : '1 1 320px', minWidth: 0 }}>
                      <span style={{ fontSize: 10, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={f.label}>{f.label}</span>
                      <input
                        type={f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text'}
                        min={f.type === 'number' ? f.min : undefined}
                        max={f.type === 'number' ? f.max : undefined}
                        step={f.type === 'number' ? (f.integer ? 1 : 'any') : undefined}
                        value={config[f.key] || ''}
                        onChange={e => setConfig(c => ({ ...c, [f.key]: e.target.value }))}
                        placeholder={f.placeholder || ''}
                        style={{
                          ...inputBase,
                          ...(f.type === 'number'
                            ? { width: '100%', padding: '11px 12px', fontVariantNumeric: 'tabular-nums' }
                            : { width: '100%', minWidth: 0, padding: '11px 15px' }),
                          boxSizing: 'border-box',
                          fontSize: 14,
                        }}
                      />
                      {f.hint && <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>{f.hint}</span>}
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12, lineHeight: 1.6, maxWidth: '78ch' }}>
                  Declared by this skill&apos;s <code>tool.mjs</code> and stored in its own <code>SKILL.md</code>, so a copy of the skill keeps its settings.
                </div>
              </div>
            )}

            <div className="sw-section">
              <Controller
                control={control}
                name="context"
                render={({ field, fieldState }) => {
                  const baseId = `${uid}-context`;
                  const aria = fieldAria(baseId, fieldState.error);
                  return (
                    <>
                      <div {...aria.labelledByProps} className="sw-head">CONTEXT THE DJ MAY MENTION</div>
                      <div {...aria.groupProps} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
                        {knownContext.map(cf => {
                          const on = field.value.includes(cf);
                          return (
                            <button
                              key={cf}
                              type="button"
                              onClick={() => field.onChange(on ? field.value.filter(x => x !== cf) : [...field.value, cf])}
                              style={chipStyle(on)}
                            >
                              <span style={markStyle(on)} />
                              <span>{CONTEXT_FIELD_LABELS[cf as ContextField] || cf}</span>
                            </button>
                          );
                        })}
                      </div>
                      {fieldState.error && (
                        <div {...aria.errorProps} role="alert" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 14 }}>
                          {fieldState.error.message}
                        </div>
                      )}
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 14, lineHeight: 1.6, maxWidth: '78ch' }}>
                        Switch on only what&apos;s topical for this segment. A context left dark stays out of the prompt, so the DJ stops working it into every break.
                      </div>
                    </>
                  );
                }}
              />
            </div>

            <div className="sw-section">
              <Controller
                control={control}
                name="tags"
                render={({ field, fieldState }) => {
                  const baseId = `${uid}-tags`;
                  const aria = fieldAria(baseId, fieldState.error);
                  return (
                    <>
                      <div {...aria.labelledByProps} className="sw-head">TAGS</div>
                      <div {...aria.groupProps} className="mt-4 max-w-[720px]">
                        <TagField
                          value={field.value}
                          onChange={field.onChange}
                          pattern={SKILL_TAG_RE}
                          max={TAGS_PER_SKILL_LIMIT}
                          charMax={24}
                          suggestions={tagSuggestions}
                          noun="skill"
                        />
                      </div>
                      {fieldState.error && (
                        <div {...aria.errorProps} role="alert" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 12 }}>
                          {fieldState.error.message}
                        </div>
                      )}
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10 }}>
                        For filtering the skill list: by show, mood, type. They travel with the skill when it is exported or shared.
                      </div>
                    </>
                  );
                }}
              />
            </div>

            {isEdit && roster.length > 0 && (
              <div className="sw-section">
                <div className="sw-head">
                  <div>WHICH DJS RUN IT</div>
                  <div className="flex items-baseline gap-3 text-[10px] font-bold tracking-[0.16em] uppercase">
                    <span className="mono-num text-muted">{assigned.length} of {roster.length}</span>
                    <button type="button" className="text-muted hover:text-ink disabled:opacity-40" disabled={assigned.length === roster.length} onClick={() => setAssigned(roster.map(p => p.id))}>All</button>
                    <button type="button" className="text-muted hover:text-ink disabled:opacity-40" disabled={assigned.length === 0} onClick={() => setAssigned([])}>None</button>
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2.5">
                  {roster.map(p => {
                    const on = assigned.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setAssigned(cur => (on ? cur.filter(id => id !== p.id) : [...cur, p.id]))}
                        className={
                          'group grid grid-cols-[44px_1fr] items-center gap-3 border p-2 text-left transition-colors '
                          + (on
                            ? 'border-ink bg-[var(--ink-soft)]'
                            : 'border-dashed border-ink/30 hover:border-solid hover:border-ink/60')
                        }
                      >
                        <span className={'relative grid size-11 place-items-center overflow-hidden border bg-[var(--ink-softer)] ' + (on ? 'border-ink' : 'border-ink/30 opacity-60 grayscale')}>
                          <span className="text-[13px] font-extrabold tracking-[-0.02em] text-muted">{initialsFor(p.name)}</span>
                          {p.avatar && (
                            <img
                              src={`${API_BASE}/persona-avatar/${encodeURIComponent(p.id)}`}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover"
                              onError={e => { e.currentTarget.style.visibility = 'hidden'; }}
                            />
                          )}
                        </span>
                        <span className="grid min-w-0 gap-0.5">
                          <span className={'truncate text-[13px] ' + (on ? 'font-bold text-ink' : 'font-medium text-muted')}>{p.name}</span>
                          {p.tagline ? <span className="truncate text-[11px] text-muted">{p.tagline}</span> : null}
                          <span className={'flex items-center gap-1.5 text-[9px] font-bold tracking-[0.18em] uppercase ' + (on ? 'text-vermilion' : 'text-muted')}>
                            <span aria-hidden className={'size-1.5 rounded-full ' + (on ? 'bg-vermilion' : 'border border-ink/40')} />
                            {on ? 'runs it' : 'sits out'}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12, lineHeight: 1.5, maxWidth: '78ch' }}>
                  The same assignments as each persona&apos;s Skills card. The skill also has to be on station-wide (the on-air toggle below).
                </div>
              </div>
            )}

            <div className="sw-section">
              <div className="sw-head">
                <div>THE BRIEF · WHAT THE DJ SAYS, AND WHEN TO STAY SILENT</div>
                {!custom && defaults && (
                  <button
                    type="button"
                    onClick={resetToDefault}
                    disabled={busy}
                    className="sw-ghost"
                    title="Restore this built-in's shipped SKILL.md and tool.mjs from the image"
                    style={{ flex: 'none', padding: '6px 12px', background: 'transparent', color: 'var(--muted)', border: '1px solid color-mix(in oklab, var(--ink) 24%, transparent)', fontSize: 10, fontWeight: 700, letterSpacing: '0.18em', textTransform: 'uppercase', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1 }}
                  >
                    ↺ Reset to default
                  </button>
                )}
              </div>
              <p className="sw-dropcap" style={{ fontSize: 13, lineHeight: 1.65, color: 'var(--muted)', margin: '14px 0', maxWidth: '74ch' }}>
                Write it the way the DJ would read it on air: one or two lines, in character. Say plainly when the segment is better left unaired.
              </p>
              <TextareaField
                control={control}
                name="brief"
                label="The brief"
                rows={7}
                placeholder="What should the DJ say — and when should it stay quiet?"
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                <span style={{ fontSize: 10, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 600 }}>DJ VOICE · IN CHARACTER</span>
                <span style={{ fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{briefValue.length} CHARS</span>
              </div>
              {isEdit && toolPending && (
                <PendingToolReview
                  slug={kind}
                  fileId={fileId}
                  onResolved={async () => {
                    // Only the tool flags: the brief may hold unsaved edits.
                    const refreshed = await fileQuery.refetch();
                    if (refreshed.data) {
                      setHasTool(!!refreshed.data.hasTool);
                      setToolPending(!!refreshed.data.toolPending);
                      setConfigFields(Array.isArray(refreshed.data.configFields) ? refreshed.data.configFields : []);
                    }
                  }}
                />
              )}
              {hasTool && (
                <div style={{ marginTop: 14, border: '1px solid color-mix(in oklab, var(--ink) 24%, transparent)', borderLeft: '3px solid var(--accent)', padding: '12px 14px', fontSize: 12, lineHeight: 1.6, color: 'var(--muted)' }}>
                  A <code>tool.mjs</code> data fetcher is attached and runs each tick before the DJ speaks. It isn&apos;t editable here; edit it on disk in <code>state/skills/{kind}/</code>, then Rescan.{custom ? ' Deleting the skill removes it too.' : ' Use ↺ Reset to default to restore the shipped version.'}
                </div>
              )}
            </div>
          </div>
        )}

      <V3AlertDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete skill"
        description={`Delete the “${skill?.name ?? ''}” skill? This removes state/skills/${skill?.name ?? ''}/ from disk and can't be undone.`}
        confirmLabel="delete skill"
        danger
        onConfirm={remove}
      />
    </EditorDialog>
  );
}
