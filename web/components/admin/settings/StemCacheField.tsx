'use client';

// The Stem cache switch (Settings → Stems). One control, but it reads and
// writes only the cache of the stem style in use: Legacy's `audio.stemCache` or
// New Style's `transitions.cacheNewStyleStems`. The other style's stored value
// is never touched, so changing style shows that style's own value, and
// nothing is migrated or reset. "In use" is the style the form would save
// (`stemsStyle`), so a style picked but not saved yet already drives it.
//
// The two caches are different things. Legacy keeps whole-track stems, its
// blends need them (broadcast/stem-status.ts 'stem-cache'), and while Legacy is
// the style in use analysis fills them in across the library (the controller
// gates that on Legacy: music/analyze.ts, broadcast/pick-stems.ts). New Style
// separates as a pair is picked and works with its cache off; with it on it
// keeps each transition's stem windows (music/pick-window-cache.ts). Shown
// only while stems are on, as the two switches it replaced were.
import { Label } from '../../ui/label';
import { Seg } from '../ui';

/** The form fields the switch reads and writes. */
export interface StemCacheFields {
  stemsStyle: 'legacy' | 'new-style';
  stemCache: boolean;
  cacheNewStyleStems: boolean;
}
type StemStyle = StemCacheFields['stemsStyle'];

const STYLE_NAME: Record<StemStyle, string> = { legacy: 'Legacy', 'new-style': 'New Style' };

export const STEM_CACHE_CONFIRM: Record<StemStyle, { title: string; description: string }> = {
  legacy: {
    title: 'Turn on the Legacy stem cache?',
    description: 'Legacy keeps whole-track stems, 13\u201325 MB a track, oldest evicted past the stem cache budget. '
      + 'While Legacy is the style in use, later analysis runs separate every track that has no stems yet, '
      + 'which needs the heavy analyzer (Demucs). New Style\u2019s cache is not changed.',
  },
  'new-style': {
    title: 'Turn on the New Style stem cache?',
    description: 'New Style works with the cache off. With it on, it keeps each transition\u2019s stem windows on disk '
      + 'for reuse, within the stem cache budget, which can speed up later transitions. Legacy\u2019s cache is not changed.',
  },
};

/** What the switch shows: the stored cache of the style in use. */
export function stemCacheShown(t: StemCacheFields): boolean {
  return t.stemsStyle === 'legacy' ? t.stemCache : t.cacheNewStyleStems;
}

/** What a press of On or Off writes to the form: the cache of the style in
 *  use, and nothing of the other style's. */
export function stemCacheWrite<T extends StemCacheFields>(t: T, on: boolean): T {
  return t.stemsStyle === 'legacy' ? { ...t, stemCache: on } : { ...t, cacheNewStyleStems: on };
}

export function StemCacheField({ stemsEnabled, transitions, onChange }: {
  stemsEnabled: boolean;
  transitions: StemCacheFields;
  onChange: (id: 'on' | 'off') => void;
}) {
  if (!stemsEnabled) return null;
  const style = transitions.stemsStyle;
  const name = STYLE_NAME[style];
  return (
    <div className="field">
      <Label>Stem cache · {name}</Label>
      <Seg
        aria-label={`Stem cache for ${name}`}
        options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
        value={stemCacheShown(transitions) ? 'on' : 'off'}
        onChange={id => onChange(id === 'on' ? 'on' : 'off')}
      />
      <div className="field-hint">
        Keeps the drum, bass, vocal and other stems the heavy analyzer separates, oldest evicted past the
        budget. Needs the heavy analyzer image (Demucs).
      </div>
      {style === 'legacy' ? (
        <div className="field-hint">
          Legacy keeps whole-track stems (13&ndash;25&nbsp;MB a track), and its blends need them. With the cache
          on, later analysis runs separate every track that has no stems yet, and pick time can separate a missing pair.
        </div>
      ) : (
        <div className="field-hint">
          New Style works with the cache off: it separates the stems a transition needs as the pair is picked.
          With the cache on, it keeps each transition&rsquo;s stem windows for reuse.
        </div>
      )}
      <div className="field-hint">
        Each style keeps its own setting. This switch changes {name}&rsquo;s only.
      </div>
    </div>
  );
}
