'use client';

// Per-call models for one LLM leg (controller schemas/llm-call-models.ts).
// Under the leg's Model field, a "Context routing" switch: off (the default)
// sends every call on this leg to the leg's model and hides the table; on
// opens the table, where each kind of call the station makes can name its own
// model on the leg's provider (an empty row uses the leg's model). Each area
// is a collapsible heading, closed by default, whose picker sets every row
// in it at once. Turning it
// off keeps the table for later. Switch and table are leg fields, so the swap
// button moves both with their leg (controller settings/llm-swap.ts).
// A row names a model on the leg's provider, so a provider switched in the
// form flags the whole table, and a row the provider does not list is
// flagged too. Row edits are pure (call-models.ts): kept as typed until Save.
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { LLM_CALL_GROUPS, LLM_CALL_KINDS } from '@/lib/schemas.generated';
import { cn } from '../../../lib/cn';
import { ModelCombobox } from '../llm/ModelCombobox';
import { Input } from '../../ui/input';
import { Btn, Pill } from '../ui';
import { setCallModel, setCallModels, unlistedCallModels } from './call-models';

interface CallModelsTableProps {
  /** 'main' or 'backup': the leg this table routes. */
  leg: 'main' | 'backup';
  /** The leg's own model, what an empty row uses. */
  legModel: string;
  /** The leg provider's discovered models; empty = type an id. */
  models: string[];
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  /** This leg's "Context routing" switch; on opens the table. */
  on: boolean;
  onToggle: (on: boolean) => void;
  /** The leg's provider in the form, and as saved: rows were picked on the
   *  saved one, so a switch in the form flags them. */
  provider: string;
  savedProvider?: string;
}

export function CallModelsTable({ leg, legModel, models, value, onChange, on, onToggle, provider, savedProvider }: CallModelsTableProps) {
  const set = Object.keys(value).filter(k => value[k]).length;
  const legName = leg === 'main' ? 'main model' : 'backup model';
  const providerSwitched = set > 0 && !!savedProvider && provider !== savedProvider;
  const unlisted = new Set(unlistedCallModels(value, models));
  const setRow = (id: string, model: string) => onChange(setCallModel(value, id, model));
  // A section's picker: every row of the section to one model at once
  // (empty clears them).
  const setMany = (ids: readonly string[], model: string) => onChange(setCallModels(value, ids, model));

  return (
    <div className="grid gap-3">
      <label className="flex cursor-pointer items-start gap-2 text-[13px] leading-[1.5] text-ink">
        <input
          type="checkbox"
          checked={on}
          onChange={e => onToggle(e.target.checked)}
          className="mt-1 accent-[var(--accent)]"
        />
        <span className="min-w-0">
          <b>Context routing</b>
          {set > 0 && <Pill className={cn('ml-2', !on && 'opacity-50')}>{set}</Pill>}
          <span className="block text-[12px] text-muted">
            {on
              ? `Each kind of call below runs on the model you pick for it; an empty row uses the ${legName}.`
              : `Off: every call uses the ${legName}.${set > 0 ? ` Your ${set} per-call choice${set === 1 ? ' is' : 's are'} kept for when you turn it back on.` : ' Turn on to pick a model per kind of call.'}`}
          </span>
        </span>
      </label>

      {providerSwitched && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[12px] text-vermilion">
          <span className="min-w-0 flex-1">
            {`This leg's provider is now ${provider}, but the ${set} per-call model${set === 1 ? ' was' : 's were'} picked on ${savedProvider}, which ${provider} may not serve. Pick them again, or clear the table.`}
          </span>
          <Btn onClick={() => onChange({})}>Clear this table</Btn>
        </div>
      )}

      {on && (
        <div className="grid gap-3 border-l border-[var(--separator-strong)] pl-4">
          <div className="field-hint">
            Models come from this leg&apos;s provider. Empty uses the {legName}
            {legModel ? <> (<code>{legModel}</code>)</> : null}. A tool-capable model suits <b>Track selection</b>;
            a stronger writer suits <b>DJ speech</b>.
            {leg === 'backup' && ' On failover a call runs on its backup row, or the backup model.'}
          </div>
          {LLM_CALL_GROUPS.map(group => (
            <GroupSection
              key={group.id}
              group={group}
              legName={legName}
              models={models}
              value={value}
              unlisted={unlisted}
              setRow={setRow}
              setMany={setMany}
            />
          ))}
          {set > 0 && (
            <div>
              <Btn onClick={() => onChange({})}>Clear this table</Btn>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// One model field: the discovered list when there is one, else free text.
function ModelField({ models, value, onChange, placeholder }: { models: string[]; value: string; onChange: (v: string) => void; placeholder: string }) {
  return models.length > 0 ? (
    <ModelCombobox allowCustom models={models} value={value} onChange={onChange} placeholder={placeholder} className="min-w-0 flex-1" />
  ) : (
    <Input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className="min-w-0 flex-1" />
  );
}

interface GroupSectionProps {
  group: (typeof LLM_CALL_GROUPS)[number];
  legName: string;
  models: string[];
  value: Record<string, string>;
  /** Rows whose model the provider does not list. */
  unlisted: ReadonlySet<string>;
  setRow: (id: string, model: string) => void;
  setMany: (ids: readonly string[], model: string) => void;
}

// One area of the table: a collapsible heading (closed by default) with a
// picker that sets every row of the area, and the rows beneath it.
function GroupSection({ group, legName, models, value, unlisted, setRow, setMany }: GroupSectionProps) {
  const [open, setOpen] = useState(false);
  const kinds = LLM_CALL_KINDS.filter(k => k.group === group.id);
  if (kinds.length === 0) return null;
  const ids = kinds.map(k => k.id);
  const set = ids.filter(id => value[id]).length;
  const notListed = ids.filter(id => unlisted.has(id)).length;
  // The section picker shows a model only when every row shares it.
  const first = value[ids[0] ?? ''] ?? '';
  const shared = ids.every(id => (value[id] ?? '') === first) ? first : '';
  const mixed = !shared && set > 0;

  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--separator-strong)] pt-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-[inherit] text-[13px] text-ink"
        >
          <ChevronRight className={cn('size-3 shrink-0 text-vermilion transition-transform', open && 'rotate-90')} strokeWidth={2.5} aria-hidden />
          <b>{group.label}</b>
          <span className="hidden truncate text-[12px] text-muted sm:inline">· {group.hint}</span>
          <span className="shrink-0 text-[11px] text-muted">{set}/{ids.length}</span>
          {notListed > 0 && <span className="shrink-0 text-[11px] text-vermilion">{notListed} not listed</span>}
        </button>
        <div className="flex w-full items-center gap-1 sm:w-[46%]">
          <ModelField
            models={models}
            value={shared}
            onChange={v => setMany(ids, v)}
            placeholder={mixed ? 'mixed: pick to set all' : `all: ${legName} (default)`}
          />
          {set > 0 && (
            <Btn onClick={() => setMany(ids, '')} title={`Every ${group.label} row to the ${legName}`} aria-label={`Reset ${group.label} to the ${legName}`}>×</Btn>
          )}
        </div>
      </div>
      {open && (
        <table className="w-full border-collapse text-[12px]">
          <tbody>
            {kinds.map(k => (
              <tr key={k.id} className="border-t border-[var(--separator)] align-top">
                <td className="w-[55%] py-1.5 pr-3">
                  <div className="font-semibold text-ink">{k.label}</div>
                  <div className="text-muted">{k.description}</div>
                  <code className="text-[10px] text-muted">{[k.id, ...(k.aliases ?? [])].join(' · ')}</code>
                </td>
                <td className="py-1.5">
                  <div className="flex items-center gap-1">
                    <ModelField
                      models={models}
                      value={value[k.id] ?? ''}
                      onChange={v => setRow(k.id, v)}
                      placeholder={`${legName} (default)`}
                    />
                    {value[k.id] && (
                      <Btn onClick={() => setRow(k.id, '')} title={`Use the ${legName}`} aria-label={`Reset ${k.label} to the ${legName}`}>×</Btn>
                    )}
                  </div>
                  {unlisted.has(k.id) && (
                    <div className="mt-1 text-[11px] text-vermilion">This provider does not list <code>{value[k.id]}</code>.</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
