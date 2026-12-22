'use client';

// The one Stem cache switch for both stem styles (Settings → Stems). It writes
// two stored settings, Legacy's `audio.stemCache` and New Style's
// `transitions.cacheNewStyleStems`, so On cannot turn on one without the
// other. Its words therefore say what On turns on for Legacy: whole-track
// stems, and analysis that separates every track with none yet, whenever
// Legacy is the style in use (the controller gates both on that: music/
// analyze.ts, broadcast/pick-stems.ts). Shown only while stems are on, as the
// two switches it replaced were.
import { Label } from '../../ui/label';
import { Seg } from '../ui';

export const STEM_CACHE_CONFIRM = {
  title: 'Turn on the stem cache for both styles?',
  description: 'One switch covers both styles. New Style keeps each transition\u2019s stem windows for reuse. '
    + 'Legacy keeps whole-track stems, 13\u201325 MB a track, and whenever Legacy is the style in use, '
    + 'later analysis runs separate every track that has no stems yet. Both count against the stem cache budget.',
};

/** The form fields the switch reads and writes. */
export interface StemCacheFields {
  stemsStyle: 'legacy' | 'new-style';
  stemCache: boolean;
  cacheNewStyleStems: boolean;
}

/** What the switch shows: on, off, or null (neither tab) while the two stored
 *  values differ. */
export function stemCacheShown(t: StemCacheFields): boolean | null {
  return t.stemCache === t.cacheNewStyleStems ? t.stemCache : null;
}

/** What a press of On or Off writes to the form. */
export function stemCacheWrite<T extends StemCacheFields>(t: T, on: boolean): T {
  return { ...t, stemCache: on, cacheNewStyleStems: on };
}

export function StemCacheField({ stemsEnabled, transitions, onChange }: {
  stemsEnabled: boolean;
  transitions: StemCacheFields;
  onChange: (id: 'on' | 'off') => void;
}) {
  if (!stemsEnabled) return null;
  const legacy = transitions.stemCache;
  const newStyle = transitions.cacheNewStyleStems;
  const shown = stemCacheShown(transitions);
  return (
    <div className="field">
      <Label>Stem cache</Label>
      <Seg
        aria-label="Stem cache"
        options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
        value={shown === null ? '' : shown ? 'on' : 'off'}
        onChange={id => onChange(id === 'on' ? 'on' : 'off')}
      />
      <div className="field-hint">
        Keeps the drum, bass, vocal and other stems the heavy analyzer separates, oldest evicted past the
        budget. Needs the heavy analyzer image (Demucs).
      </div>
      <div className="field-hint">
        One switch for both styles. New Style works with the cache off; with it on, it keeps each
        transition&rsquo;s stem windows for reuse. On also turns on Legacy&rsquo;s cache, which keeps
        whole-track stems (13&ndash;25&nbsp;MB a track): whenever Legacy is the style in use, later analysis
        runs separate every track that has no stems yet, and pick time can separate a missing pair.
      </div>
      {legacy !== newStyle && (
        <div className="field-hint">
          Current settings are Legacy {legacy ? 'on' : 'off'} and New Style {newStyle ? 'on' : 'off'}.
          Choose On or Off to apply one setting to both.
        </div>
      )}
    </div>
  );
}
