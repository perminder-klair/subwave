'use client';

import { useState } from 'react';
import { relTime } from '../../../lib/format';
import { useAdminAuth } from '../../../lib/adminAuth';
import { DOCTOR_NOTE_MAX, type DoctorNote } from '../../../lib/schemas.generated';
import { Btn, Card } from '../ui';
import { useChangeDocNote, useDocNotebook } from './queries';

// What DJ Doc keeps in mind from one conversation to the next. He writes some of
// it; the operator has the last word on all of it.

const BOX = 'v3-focus field-sizing-content min-h-10 w-full resize-none border border-ink bg-[var(--bg)] px-3 py-2 text-[14px] leading-[1.5] text-ink placeholder:text-muted [@media(hover:none)]:text-[16px]';

export default function Notebook() {
  const { adminFetch } = useAdminAuth();
  const { data: notes, error } = useDocNotebook(adminFetch);
  const change = useChangeDocNote(adminFetch);
  const [text, setText] = useState('');
  const add = () => {
    const note = text.trim();
    if (note) change.mutate({ text: note }, { onSuccess: () => setText('') });
  };
  return (
    <Card title="Notebook">
      <div className="flex flex-col gap-5">
        <p className="max-w-[62ch] text-[14px] leading-[1.6]">
          DJ Doc reads these notes in every conversation. He adds one when you tell him something worth keeping. The DJ on air never sees them.
        </p>
        <form onSubmit={(e) => { e.preventDefault(); add(); }} className="flex flex-col items-start gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={DOCTOR_NOTE_MAX} aria-label="New note" placeholder="Sunday mornings stay quiet" className={BOX} />
          <Btn type="submit" tone="accent" disabled={!text.trim() || change.isPending}>Add note</Btn>
        </form>
        {error && <p role="alert" className="text-[13px]">The notebook could not be opened. {error.message}</p>}
        {notes?.length === 0 && <p className="text-[14px] text-muted">Nothing written down yet.</p>}
        {!!notes?.length && (
          <ul className="flex flex-col border-t border-[color:var(--separator-strong)]">
            {notes.map((n) => <Note key={n.id} note={n} busy={change.isPending} onChange={(next, onDone) => change.mutate({ id: n.id, text: next }, { onSuccess: onDone })} />)}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Note({ note, busy, onChange }: { note: DoctorNote; busy: boolean; onChange: (text: string | null, onDone?: () => void) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <li className="flex flex-col gap-2 border-b border-[color:var(--separator-strong)] py-3">
      {draft === null
        ? <p className="text-[14px] leading-[1.55] break-words whitespace-pre-wrap">{note.text}</p>
        : <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} maxLength={DOCTOR_NOTE_MAX} aria-label="Edit note" autoFocus className={BOX} />}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-[12px] text-muted">{note.by === 'doc' ? 'DJ Doc' : 'You'}, {relTime(note.at)} ago</span>
        {draft === null ? (
          <>
            <Btn sm onClick={() => setDraft(note.text)}>Edit</Btn>
            <Btn sm disabled={busy} onClick={() => onChange(null)}>Delete</Btn>
          </>
        ) : (
          <>
            <Btn sm onClick={() => setDraft(null)}>Cancel</Btn>
            <Btn sm tone="accent" disabled={busy || !draft.trim()} onClick={() => onChange(draft.trim(), () => setDraft(null))}>Save</Btn>
          </>
        )}
      </div>
    </li>
  );
}
