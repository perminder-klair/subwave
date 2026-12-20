import type { ReactNode } from 'react';
import { Check, CircleAlert, RefreshCw, TriangleAlert } from 'lucide-react';
import { cn } from '../../../lib/cn';

// One line of the Library page's status list, under the count tiles. Each row is
// one fact: a title that can be read on its own, the detail behind it, and at
// most one action. The tone says whose move it is, so a glance down the glyph
// column separates what is fine from what waits on the operator:
//   ok      nothing to do
//   auto    the station takes it by itself
//   todo    waits on the operator
//   blocked something is stopped until the operator acts
export type StatusTone = 'ok' | 'auto' | 'todo' | 'blocked';

const GLYPH: Record<StatusTone, ReactNode> = {
  ok: <Check size={13} aria-hidden />,
  auto: <RefreshCw size={12} aria-hidden />,
  todo: <CircleAlert size={13} aria-hidden />,
  blocked: <TriangleAlert size={13} aria-hidden />,
};
const TONE_WORD: Record<StatusTone, string> = {
  ok: 'Fine', auto: 'Automatic', todo: 'To do', blocked: 'Blocked',
};

export function StatusList({ children }: { children: ReactNode }) {
  return <ul className="lib-status">{children}</ul>;
}

export function StatusRow({ tone, title, children, action }: {
  tone: StatusTone;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className={cn('lib-status-row', `lib-status-row--${tone}`)}>
      <span className="lib-status-glyph" title={TONE_WORD[tone]}>
        {GLYPH[tone]}<span className="sr-only">{TONE_WORD[tone]}: </span>
      </span>
      <span className="lib-status-body">
        <span className="lib-status-title">{title}</span>
        {children && <span className="lib-status-detail">{children}</span>}
      </span>
      {action && <span className="lib-status-action">{action}</span>}
    </li>
  );
}

// A row's text action: the same vermilion link the old banners used.
export function StatusLink({ onClick, disabled, children }: {
  onClick: () => void; disabled?: boolean; children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="text-[11px] font-bold whitespace-nowrap text-vermilion underline-offset-2 hover:underline disabled:opacity-50">
      {children}
    </button>
  );
}
