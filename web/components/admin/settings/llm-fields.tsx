'use client';

// The field editors the LLM section's two legs share (LlmSection.tsx,
// LlmLegFields.tsx): Gemini safety, custom request headers, request-body
// fields and the reasoning level. Each takes the leg it edits, so the
// primary's settings never reach the fallback. HeaderRowsEditor also serves
// the Library tagger's embedding headers (LibrarySection.tsx).

import type { ChangeEvent } from 'react';
import { fieldAria } from '../../../lib/form';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Btn, Seg } from '../ui';
import {
  LLM_BODY_PARAM_PRESETS, LLM_BODY_PARAMS_MAX, bodyParamProblem, fillBodyParamsPreset,
  type LlmBodyParamRow, type LlmLegId,
} from './llmBodyParams';
import {
  REASONING_EFFORT_OPTIONS, reasoningEffortHiddenHint, reasoningEffortHint,
  reasoningEffortShown, setReasoningEffort, type ReasoningEffort, type ReasoningLegView,
} from './reasoningEffort';
import type { SectionProps, LlmHeaderRow } from './shared';
import {
  LLM_HEADER_NAME_RE,
  LLM_HEADER_VALUE_RE,
  LLM_HEADER_VALUE_MAX,
  LLM_HEADERS_MAX,
  type GeminiSafety,
} from '@/lib/schemas.generated';

const GEMINI_SAFETY_LABELS: { id: keyof GeminiSafety; label: string }[] = [
  { id: 'harassment', label: 'Harassment' },
  { id: 'hateSpeech', label: 'Hate speech' },
  { id: 'sexuallyExplicit', label: 'Sexually explicit' },
  { id: 'dangerousContent', label: 'Dangerous content' },
];

export function GeminiSafetyEditor({ value, onChange, idPrefix }: {
  value: GeminiSafety;
  onChange: (category: keyof GeminiSafety, checked: boolean) => void;
  idPrefix: string;
}) {
  const aria = fieldAria(idPrefix, undefined, { hasDescription: true });
  return (
    <div className="field">
      <div {...aria.labelledByProps} className="text-[13px] font-bold">Block categories</div>
      <div role="group" {...aria.groupProps} className="mt-2 flex flex-col gap-2">
        {GEMINI_SAFETY_LABELS.map(({ id, label }) => (
          <label key={id} className="flex cursor-pointer items-center gap-2 text-[13px] leading-[1.5] text-ink">
            <input
              type="checkbox"
              checked={value[id]}
              onChange={e => onChange(id, e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div {...aria.descriptionProps} className="field-hint mt-2">
        Checked categories block content with a medium or high probability of harm. Primary and
        fallback are set separately, and apply only when that model uses Google.
      </div>
    </div>
  );
}

// Custom request headers for an openai-compatible gateway (#1618). A row list
// rather than a map: the operator types a name one character at a time, and a
// map keyed by that name loses the row on every blank or duplicate key.
//
// Values already on file arrive redacted as the literal 'set' (getRedacted),
// and posting that back keeps the stored value — so an untouched row shows as
// "on file" and is left alone rather than being re-typed to survive a save.
export function HeaderRowsEditor({
  rows, onChange, disabled, idPrefix,
}: {
  rows: LlmHeaderRow[];
  onChange: (next: LlmHeaderRow[]) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const setRow = (i: number, patch: Partial<LlmHeaderRow>) =>
    onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  const problem = (r: LlmHeaderRow): string => {
    const name = (r.name || '').trim();
    const value = (r.value || '').trim();
    if (!name && !value) return '';
    if (!name) return 'Name a header';
    if (!LLM_HEADER_NAME_RE.test(name)) return 'Letters, digits and - . _ only, up to 64 chars';
    if (value === 'set') return ''; // the redaction sentinel — the real value is on file
    if (value.length > LLM_HEADER_VALUE_MAX) return `Value must be ${LLM_HEADER_VALUE_MAX} chars or fewer`;
    if (value && !LLM_HEADER_VALUE_RE.test(value)) return 'Value must be printable ASCII on a single line';
    return '';
  };

  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const err = problem(r);
        return (
          <div key={`${idPrefix}-${i}`} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                value={r.name}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { name: e.target.value })}
                placeholder="x-my-gateway-session"
                disabled={disabled}
                aria-label="Header name"
                className="max-w-[220px]"
              />
              <Input
                value={r.value}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { value: e.target.value })}
                placeholder={r.value === 'set' ? '•••••• (on file)' : 'value'}
                disabled={disabled}
                aria-label="Header value"
                className="max-w-[260px]"
              />
              <Btn onClick={() => onChange(rows.filter((_, n) => n !== i))} disabled={disabled}>
                Remove
              </Btn>
            </div>
            {err && <div className="text-xs text-vermilion">{err}</div>}
          </div>
        );
      })}
      <div>
        <Btn
          onClick={() => onChange([...rows, { name: '', value: '' }])}
          disabled={disabled || rows.length >= LLM_HEADERS_MAX}
        >
          Add header
        </Btn>
      </div>
    </div>
  );
}

// One `{ key, value }` row list of request-body fields (#2296). Values that
// parse as JSON (false, 128, {"a":1}, null) are sent as JSON, anything else
// as a string. Problems are what the save would refuse, from the mirrored rule.
function BodyParamRowsEditor({ rows, onChange, idPrefix, keyPlaceholder, valuePlaceholder, addLabel }: {
  rows: LlmBodyParamRow[];
  onChange: (next: LlmBodyParamRow[]) => void;
  idPrefix: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
  addLabel: string;
}) {
  const setRow = (i: number, patch: Partial<LlmBodyParamRow>) =>
    onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const err = bodyParamProblem(r, rows);
        return (
          <div key={`${idPrefix}-${i}`} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                value={r.key}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { key: e.target.value })}
                placeholder={keyPlaceholder}
                aria-label="Field name"
                className="max-w-[220px]"
              />
              <Input
                value={r.value}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { value: e.target.value })}
                placeholder={valuePlaceholder}
                aria-label="Field value"
                className="max-w-[260px]"
              />
              <Btn onClick={() => onChange(rows.filter((_, n) => n !== i))}>Remove</Btn>
            </div>
            {err && <div className="text-xs text-vermilion">{err}</div>}
          </div>
        );
      })}
      <div>
        <Btn onClick={() => onChange([...rows, { key: '', value: '' }])} disabled={rows.length >= LLM_BODY_PARAMS_MAX}>
          {addLabel}
        </Btn>
      </div>
    </div>
  );
}

// The Default / Low / Medium / High control under a leg's Reasoning switch
// (#2296). Shown only while reasoning is On, and only where the leg can
// express a level (reasoningEffort.ts); elsewhere a hint points at Request
// parameters when the leg has them.
export function ReasoningEffortField({ leg, view, on, value, setForm }: {
  leg: LlmLegId;
  view: ReasoningLegView;
  on: boolean;
  value: ReasoningEffort;
  setForm: SectionProps['setForm'];
}) {
  if (!on) return null;
  if (!reasoningEffortShown(view)) {
    const hint = reasoningEffortHiddenHint(view);
    return hint ? <div className="field-hint mt-2 max-w-[480px]">{hint}</div> : null;
  }
  return (
    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
      <div>
        <div className="text-[13px] font-bold">{leg === 'primary' ? 'Reasoning level' : 'Backup reasoning level'}</div>
        <div className="field-hint mt-1 max-w-[440px]">{reasoningEffortHint(view)}</div>
      </div>
      <Seg
        accent
        value={value}
        options={REASONING_EFFORT_OPTIONS.map(o => ({ id: o.id, label: o.label }))}
        onChange={v => setForm(setReasoningEffort(leg, v as ReasoningEffort))}
      />
    </div>
  );
}

// Both request-body lists for one leg, shown for the openai-compatible
// transport (openai-compatible, local or hosted, and locca) only.
export function BodyParamsFields({ leg, bodyParams, toolCallBodyParams, setForm }: {
  leg: LlmLegId;
  bodyParams: LlmBodyParamRow[];
  toolCallBodyParams: LlmBodyParamRow[];
  setForm: SectionProps['setForm'];
}) {
  const setList = (list: 'bodyParams' | 'toolCallBodyParams', rows: LlmBodyParamRow[]) =>
    setForm(f => (leg === 'primary'
      ? { ...f, llm: { ...f.llm, [list]: rows } }
      : { ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, [list]: rows } } }));
  return (
    <>
      <div className="field">
        <Label>Request parameters</Label>
        <BodyParamRowsEditor
          idPrefix={`llm-${leg}-body-param`}
          rows={bodyParams}
          onChange={rows => setList('bodyParams', rows)}
          keyPlaceholder="enable_thinking"
          valuePlaceholder="false"
          addLabel="Add parameter"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {LLM_BODY_PARAM_PRESETS.map(p => (
            <Btn key={p.id} onClick={() => setForm(fillBodyParamsPreset(leg, p.id))}>
              Fill for {p.label}
            </Btn>
          ))}
        </div>
        <div className="field-hint">
          Extra fields for the body of every request to this server. SUB/WAVE&apos;s reasoning switch
          does nothing on a hosted connection, so <strong>thinking settings go here</strong> (for a
          Qwen3 on Hetzner or vLLM, <code>enable_thinking</code> = <code>false</code>; Fill adds that
          row). Values like <code>false</code>, <code>128</code> or{' '}
          <code>{'{"enable_thinking":false}'}</code> are sent as JSON. A field never replaces one
          SUB/WAVE sets, and <code>model</code>, <code>messages</code>, <code>tools</code>,{' '}
          <code>tool_choice</code> and <code>max_tokens</code> are refused. A server may accept a
          budget field and ignore it, so check{' '}
          <code>usage.completion_tokens_details.reasoning_tokens</code> in the debug log.
        </div>
      </div>
      <div className="field">
        <Label>Structured &amp; tool-call overrides</Label>
        <BodyParamRowsEditor
          idPrefix={`llm-${leg}-tool-call-param`}
          rows={toolCallBodyParams}
          onChange={rows => setList('toolCallBodyParams', rows)}
          keyPlaceholder="thinking_budget"
          valuePlaceholder="null"
          addLabel="Add override"
        />
        <div className="field-hint">
          Laid over the request parameters on picks, structured answers and every call that forces
          a tool. <strong>Put the off-switch for thinking here</strong>: a model that thinks on these
          calls truncates or is refused, and two short calls fail outright. <code>null</code> removes
          a field from these calls. DashScope&apos;s Qwen also rejects a forced tool choice while
          thinking; if picks error, set Tool choice to Auto.
        </div>
      </div>
    </>
  );
}
