'use client';
// What changing this DJ's language does to the speech corrections (Moods >
// Speech corrections). A rule set for a language applies only to lines voiced
// in it (controller audio/correction-language.ts), so a DJ moving from Greek
// to English stops getting the Greek respellings from the next line and starts
// getting the English ones, while the every-language rules follow them over.
// This only informs: it never changes a rule or blocks the save.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useFormState, type Control } from 'react-hook-form';
import type { AdminAuth } from '../../../lib/adminAuth';
import { useCorrectionLanguagesQuery } from '../settings/queries';
import type { PersonasFormValues } from './types';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function CorrectionLanguageNotice({
  control, personaId, language, adminFetch,
}: {
  control: Control<PersonasFormValues>;
  personaId: string;
  language: string;
  adminFetch: AdminAuth['adminFetch'];
}) {
  // The SAVED language: the form's baseline row for this persona, by id.
  const { defaultValues } = useFormState({ control });
  const saved = (defaultValues?.personas ?? []).find(p => p?.id === personaId)?.language;
  // Settle the typed value before asking, so a word typed is one request.
  const [typed, setTyped] = useState(language.trim());
  useEffect(() => {
    const t = setTimeout(() => setTyped(language.trim()), 400);
    return () => clearTimeout(t);
  }, [language]);
  const from = typeof saved === 'string' ? saved.trim() : null;
  const asking = from !== null && from !== typed;
  const q = useCorrectionLanguagesQuery({
    adminFetch,
    enabled: asking,
    ...(asking ? { change: { from, to: typed } } : {}),
  });
  const change = asking ? q.data?.change : null;
  if (!change || (change.stopping === 0 && change.starting === 0 && change.everyLanguage === 0)) return null;
  const toName = change.to.label || 'English';
  return (
    <div className="field-hint mt-1.5 rounded border border-ink/20 p-2 leading-snug" role="status">
      <strong>Speech corrections</strong>, after you save:{' '}
      {change.stopping > 0 && (
        <>{plural(change.stopping, 'rule', 'rules')} set for {change.from.label} will stop applying to this DJ. </>
      )}
      {change.to.code === null ? (
        <>{toName} is not a language the station recognises, so only rules for every language will apply. </>
      ) : change.starting > 0 ? (
        <>{plural(change.starting, 'rule', 'rules')} set for {toName} will start applying. </>
      ) : null}
      {change.everyLanguage > 0 && (
        <>{plural(change.everyLanguage, 'rule', 'rules')} for every language will now apply to {toName} lines too. </>
      )}
      <Link href="/admin/moods?tab=speech" className="underline">Review the rules</Link>
    </div>
  );
}
