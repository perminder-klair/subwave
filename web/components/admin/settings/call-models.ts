// The per-call model table's edits (CallModelsTable.tsx), kept pure so they
// can be pinned without a browser.
//
// A row is kept as typed until Save: an edit never drops a row because it
// reads like the leg's own model, or a free-text row would empty itself
// mid-word (typing `llama3.1` over a leg on `llama3` matched at `llama3`).
// Only an empty row is gone at once. `callModelsForSave` drops the rows that
// name the leg's own model, which route nowhere new.

export type CallModels = Record<string, string>;

/** One row set to `model`; empty clears it. */
export function setCallModel(value: CallModels, id: string, model: string): CallModels {
  return setCallModels(value, [id], model);
}

/** Every row in `ids` set to `model`; empty clears them. */
export function setCallModels(value: CallModels, ids: readonly string[], model: string): CallModels {
  const next = { ...value };
  const m = model.trim();
  for (const id of ids) {
    if (m) next[id] = m;
    else delete next[id];
  }
  return next;
}

/** The table as saved: rows on the leg's own model are dropped. */
export function callModelsForSave(value: CallModels, legModel: string): CallModels {
  const leg = legModel.trim();
  const out: CallModels = {};
  for (const [id, m] of Object.entries(value)) {
    const model = m.trim();
    if (model && model !== leg) out[id] = model;
  }
  return out;
}

/** The rows whose model the leg's provider does not list. Nothing while the
 *  provider lists nothing (unreachable, or a typed-id provider). */
export function unlistedCallModels(value: CallModels, models: readonly string[]): string[] {
  if (models.length === 0) return [];
  const listed = new Set(models);
  return Object.keys(value).filter(id => value[id] && !listed.has(value[id]));
}
