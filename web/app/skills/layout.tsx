import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Masthead from '@/components/landing/Masthead';
import DialFooter from '@/components/landing/DialFooter';

export const metadata: Metadata = {
  title: 'SUB/WAVE — Community Skills',
  description:
    'The community skill catalog for SUB/WAVE: prompt-only DJ segments other operators wrote, installable from any station’s admin console.',
};

// Shared chrome for the /skills showcase: masthead, full-width broadsheet
// column, station footer. Inlined rather than shared because the skills page is
// the only route under it.
export default function SkillsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <Masthead />
      <main className="bs-paper">
        {children}
      </main>
      <DialFooter />
    </div>
  );
}
