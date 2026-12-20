import Link from 'next/link';
import { IS_OFFICIAL_HOST } from '@/lib/site';

// The setup guide's mentions of the paid side (DJ Brain, hosted stations).
// Every install serves these pages, so like the other offers (YourStack,
// Masthead, Classified) they render only on the project's own site, where
// /cloud exists; anywhere else they render nothing. The setup layout is
// force-dynamic, so the host is read at request time, not baked in at build.

/** One paragraph for a spot that asks the reader to bring a language model. */
export function BrainNote({ lead }: { lead: string }) {
  if (!IS_OFFICIAL_HOST) return null;
  return (
    <p>
      {lead} <strong>DJ Brain</strong> is one key from SUB/WAVE Cloud: we run
      the model, and on Brain Studio the studio voice too. Choose it in the
      wizard&apos;s brain step, from $6 a month.{' '}
      <Link href="/cloud" className="bs-link">See the Cloud Edition →</Link>
    </p>
  );
}

/** The overview's box: both offers, for a reader deciding whether to self-host at all. */
export function CloudCallout() {
  if (!IS_OFFICIAL_HOST) return null;
  return (
    <div className="bs-callout">
      <div className="bs-eyebrow">NO SERVER? NO MODEL?</div>
      <p>
        <strong>SUB/WAVE Hosted</strong> runs the whole station for you, with
        nothing to install. Self-hosting but with no model to run?{' '}
        <strong>DJ Brain</strong> is one key for the model, and on Brain Studio
        the studio voice too, from $6 a month. Both fund the project, and the
        software on this page stays complete and free either way.{' '}
        <Link href="/cloud" className="bs-link">See the Cloud Edition →</Link>
      </p>
    </div>
  );
}
