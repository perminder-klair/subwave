'use client';

// "Is it working on my station?": what is in the way, in words, with a link to
// the control that fixes it, and which recent handoffs used stems. The verdict
// and every check are the controller's (broadcast/stem-status.ts); this only
// words them.

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Check, CircleHelp, X } from 'lucide-react';
import { Button } from '../../ui/button';
import { Card } from '../ui';
import { settingsHref } from '../settings/settings-link';
import { MIX_STYLE } from '../mixing-desk/stem-preview';
import type { StemCheck, StemCheckId, StemHandoff, StemStatus } from './queries';

const STEMS_SETTINGS = settingsHref('stems', 'stems');

interface CheckCopy { ok: string; blocked: string; why: string; fix: string; href: string }

export function checkCopy(id: StemCheckId, presenter: string | null): CheckCopy {
  const who = presenter ?? 'The presenter on air';
  switch (id) {
    case 'stems-on': return { ok: 'Stems are on', blocked: 'Stems are off', why: 'Every song change uses the usual transition.', fix: 'Turn on stems', href: STEMS_SETTINGS };
    case 'mix-chosen': return { ok: 'A stem mix is switched on', blocked: 'No stem mix is switched on', why: 'Stems are on, but the station hasn’t been told which kind of mix to make.', fix: 'Choose a mix', href: STEMS_SETTINGS };
    case 'pair-aware': return { ok: 'The station plans two songs at a time', blocked: 'Pair-aware transitions are off', why: 'A mix is built from both songs, so the station has to know the next one early.', fix: 'Turn it on', href: STEMS_SETTINGS };
    case 'beat-grids': return { ok: 'Whole-song beat grids are on', blocked: 'Whole-song beat grids are off', why: 'The beat grid says where each beat falls, which is how two songs are lined up.', fix: 'Turn on beat grids', href: settingsHref('library', 'beat-grids') };
    case 'stem-cache': return { ok: 'The stem cache is on', blocked: 'The stem cache is off', why: 'Legacy blends can only use stems already saved to disk.', fix: 'Turn on the cache', href: STEMS_SETTINGS };
    case 'separator': return { ok: 'The analyzer can split songs', blocked: 'The analyzer can’t split songs', why: 'Splitting needs the heavy analyzer. This station is running one without it.', fix: 'Set up the heavy analyzer', href: '/manual/analysis' };
    case 'quiet-only': return { ok: 'Songs can be split at any time', blocked: 'Quiet-only analysis is on', why: 'It stops the splitting that has to happen just before a mix.', fix: 'Open analysis options', href: '/admin/library' };
    case 'dj-mode': return { ok: `${who} mixes in DJ mode`, blocked: `${who} isn’t in DJ mode`, why: 'Only a presenter with DJ mode on blends songs. This follows whoever is on air.', fix: 'Open Personas', href: '/admin/personas' };
  }
}

const VERDICT: Record<StemStatus['verdict'], { title: string; text: string }> = {
  ready: { title: 'Ready to mix with stems', text: 'When two songs suit each other, the station mixes them with stems. When they don’t, the usual transition plays.' },
  blocked: { title: 'Stems can’t play yet', text: 'Until this is fixed, every song change uses the usual transition. Nothing else is affected.' },
  off: { title: 'Stems are off', text: 'Song changes use the usual transition. Turn stems on to try the mixes above.' },
  checking: { title: 'Checking the analyzer', text: 'The analyzer hasn’t said yet whether it can split songs. If this stays, check that it’s running.' },
};

const STYLE_WORDS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MIX_STYLE).map(([id, { label }]) => [id, label.toLowerCase()])),
  'drums-late': 'drums last', 'rhythm-late': 'drums and bass last', 'vocals-late': 'vocals last',
};
export const kindName = (kind: StemHandoff['kind']) => (kind === 'stem-beats' ? 'Stem Beats' : 'Stem Blend');
const styleWords = (h: StemHandoff) => (h.style && STYLE_WORDS[h.style] ? `, ${STYLE_WORDS[h.style]}` : '');

const MARK = { ok: Check, blocked: X, unknown: CircleHelp };
const WORD = { ok: 'Done', blocked: 'Needs fixing', unknown: 'Not known yet' };

function CheckRow({ check, presenter }: { check: StemCheck; presenter: string | null }) {
  const copy = checkCopy(check.id, presenter);
  const Mark = MARK[check.state];
  const blocked = check.state === 'blocked';
  return (
    <li className="flex items-start gap-3 py-2">
      <span role="img" aria-label={WORD[check.state]}
        className={`mt-px grid size-5 shrink-0 place-items-center border ${blocked ? 'border-destructive bg-destructive text-white' : 'border-separator-strong text-muted'}`}>
        <Mark size={12} strokeWidth={3} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${blocked ? 'font-bold text-ink' : 'text-muted'}`}>{blocked ? copy.blocked : check.state === 'unknown' ? `Not known yet: ${copy.ok.charAt(0).toLowerCase()}${copy.ok.slice(1)}` : copy.ok}</p>
        {blocked && <p className="mt-0.5 text-xs leading-relaxed text-muted">{copy.why}</p>}
      </div>
      {blocked && <Button asChild size="sm" variant="outline" className="shrink-0"><Link href={copy.href}>{copy.fix}</Link></Button>}
    </li>
  );
}

function Pair({ handoff, children }: { handoff: StemHandoff; children?: ReactNode }) {
  return (
    <li className="min-w-0 py-2">
      <p className="truncate text-sm text-ink">
        {handoff.outgoing.title ?? 'Unknown song'} <span aria-label="into" className="text-vermilion">→</span> {handoff.incoming.title ?? 'Unknown song'}
      </p>
      <p className="text-xs text-muted">{children}{kindName(handoff.kind)}{styleWords(handoff)}</p>
    </li>
  );
}

const clock = (iso: string | null) => {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? `${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ` : '';
};

export function StemsStatusView({ status }: { status: StemStatus }) {
  const { checks, handoffs, presenter, verdict } = status;
  // Off is one decision; the rest of the list would only be noise under it.
  const shown = verdict === 'off' ? checks.filter(c => c.id === 'stems-on')
    : [...checks].sort((a, b) => Number(b.state === 'blocked') - Number(a.state === 'blocked'));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="On your station">
        <h2 className="text-lg leading-tight font-extrabold text-ink">{VERDICT[verdict].title}</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">{VERDICT[verdict].text}</p>
        {status.analyzing && verdict === 'ready' && <p className="mt-2 text-sm text-ink">A library analysis run is using the analyzer, so stem mixes wait until it ends.</p>}
        <ul className="mt-3 divide-y divide-dashed divide-separator-strong border-t border-dashed border-separator-strong">
          {shown.map(check => <CheckRow key={check.id} check={check} presenter={presenter} />)}
        </ul>
      </Card>
      <Card title="Recent song changes">
        {handoffs.looked > 0
          ? <p className="text-sm text-muted"><strong className="mr-1 text-lg font-extrabold text-ink tabular-nums">{handoffs.stems} of the last {handoffs.looked}</strong> used stems.</p>
          : <p className="text-sm text-muted">Song changes show up here once the station has played a few.</p>}
        {(handoffs.next || handoffs.recent.length > 0) && (
          <ul className="mt-3 divide-y divide-dashed divide-separator-strong border-t border-dashed border-separator-strong">
            {handoffs.next && <Pair handoff={handoffs.next}><strong className="text-vermilion">Coming up</strong> · </Pair>}
            {handoffs.recent.map((h, i) => <Pair key={`${h.airedAt}-${i}`} handoff={h}>{clock(h.airedAt)}</Pair>)}
          </ul>
        )}
        {handoffs.looked > 0 && (
          <p className="mt-3 text-xs leading-relaxed text-muted">
            Most song changes won’t use stems. Both songs need a clear beat and a close tempo, and there has to be time to split them.
            The booth log on the <Link className="underline underline-offset-2" href="/admin/dash">Dashboard</Link> says why a pair was passed over.
          </p>
        )}
      </Card>
    </div>
  );
}
