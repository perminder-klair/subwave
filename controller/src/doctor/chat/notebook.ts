// DJ Doc's notebook: lasting facts about this station, in state/doctor-notebook.json.
// He writes one when the operator tells him something worth keeping; the operator
// reads, edits and deletes them on his page. Only the chat's prompt reads it,
// never anything that writes for the air. Outside the backup zip, as the chats are.

import { readFile } from 'node:fs/promises';
import { STATE_DIR } from '../../config.js';
import { DOCTOR_NOTES_MAX } from '../../schemas/doctor-chat.js';
import type { DoctorNote } from '../../schemas/doctor-chat.js';
import { createSerialFileWriter } from '../../util/atomic-file.js';
import { setAsideUnreadable } from '../../util/set-aside.js';
import { redactText } from './redact.js';
import { newId } from './store.js';

const FILE = `${STATE_DIR}/doctor-notebook.json`;
const write = createSerialFileWriter(FILE);
let notes: Promise<DoctorNote[]> | null = null;

const isNote = (n: any): n is DoctorNote => !!n && typeof n.id === 'string' && typeof n.text === 'string'
  && typeof n.at === 'string' && (n.by === 'doc' || n.by === 'operator');

function load(): Promise<DoctorNote[]> {
  notes ??= readFile(FILE, 'utf8').then((raw) => {
    const stored = JSON.parse(raw);
    if (!Array.isArray(stored)) throw new Error('not a notebook');
    return stored.filter(isNote);
  }).catch(async (err) => {
    if (err?.code !== 'ENOENT') await setAsideUnreadable(FILE, '[doctor-notebook]', err);
    return [];
  });
  return notes;
}

/** Newest first. */
export const listNotes = async (): Promise<DoctorNote[]> => [...await load()].sort((a, b) => b.at.localeCompare(a.at));

const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, ' ').trim() === b.toLowerCase().replace(/\s+/g, ' ').trim();

/** The note already there when it says the same thing. */
export async function addNote({ text, by }: Pick<DoctorNote, 'text' | 'by'>): Promise<DoctorNote> {
  const all = await load();
  const clean = redactText(text);
  const twin = all.find((n) => same(n.text, clean));
  if (twin) return twin;
  if (all.length >= DOCTOR_NOTES_MAX) throw new Error(`The notebook is full (${DOCTOR_NOTES_MAX} notes). Delete one first.`);
  const note: DoctorNote = { id: newId(), text: clean, by, at: new Date().toISOString() };
  all.push(note);
  await write(JSON.stringify(all, null, 2));
  return note;
}

export async function editNote(id: string, { text, by }: Pick<DoctorNote, 'text' | 'by'>): Promise<DoctorNote | null> {
  const all = await load();
  const note = all.find((n) => n.id === id);
  if (!note) return null;
  Object.assign(note, { text: redactText(text), by, at: new Date().toISOString() });
  await write(JSON.stringify(all, null, 2));
  return note;
}

export async function deleteNote(id: string): Promise<boolean> {
  const all = await load();
  const at = all.findIndex((n) => n.id === id);
  if (at < 0) return false;
  all.splice(at, 1);
  await write(JSON.stringify(all, null, 2));
  return true;
}

/** Test seam: read the file again, as a restart would. */
export function reloadNotebookForTest(): void { notes = null; }
