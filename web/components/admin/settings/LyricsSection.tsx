'use client';

// The listener Lyrics panel's switch, as a part of the Listeners tab
// (ListenersSection): a card, a header metric and the save payload.

import { Label } from '../../ui/label';
import { Card, Pill, Seg } from '../ui';
import type { LyricsForm, SectionProps, SettingsData } from './shared';

type LyricsPartProps = Pick<SectionProps, 'data' | 'form' | 'setForm'>;

export function lyricsMetrics(data: SettingsData) {
  const on = data.values?.lyrics?.enabled === true;
  return [{ n: on ? 'on' : 'off', l: 'lyrics panel', accent: on }];
}

export function lyricsSavePayload(ly: LyricsForm) {
  return { lyrics: { enabled: ly.enabled, lrclib: ly.lrclib } };
}

export function LyricsCard({ data, form, setForm }: LyricsPartProps) {
  const ly = form.lyrics;
  const saved = data.values?.lyrics?.enabled === true;
  const savedLrclib = data.values?.lyrics?.lrclib === true;
  return (
    <Card title="Lyrics panel" sub="time-synced lyrics on the Classic and Drift skins">
      <div className="grid gap-[18px]">
        <div className="field">
          <div className="flex items-center gap-2">
            <Label>Enabled</Label>
            {ly.enabled !== saved && <Pill tone="accent" dot>unsaved</Pill>}
          </div>
          <Seg
            aria-label="Lyrics panel"
            value={ly.enabled ? 'on' : 'off'}
            onChange={v => setForm(f => ({ ...f, lyrics: { ...f.lyrics, enabled: v === 'on' } }))}
            options={[{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }]}
          />
          <div className="field-hint">
            Shows the playing song&apos;s synced lyrics on the Classic and Drift skins, each line lighting
            as it is sung. A listener can hide them with the lyrics button or <code>L</code>. Tracks with
            only untimed lyrics show none. On publishes the lyric text to anyone who can open the player
            and costs one lookup per track on your music server. If a track runs early or late, fix its
            timing from the controls beside ♪ Lyrics in a browser signed in here.
          </div>
        </div>
        <div className="field">
          <div className="flex items-center gap-2">
            <Label>LRCLIB fallback</Label>
            {ly.lrclib !== savedLrclib && <Pill tone="accent" dot>unsaved</Pill>}
          </div>
          <Seg
            aria-label="LRCLIB fallback"
            value={ly.lrclib ? 'on' : 'off'}
            onChange={v => setForm(f => ({ ...f, lyrics: { ...f.lyrics, lrclib: v === 'on' } }))}
            options={[{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }]}
          />
          <div className="field-hint">
            When your music server has no timed lyrics for a track, look it up on{' '}
            <a href="https://lrclib.net" target="_blank" rel="noreferrer" className="underline">LRCLIB</a>, a community
            database of synced lyrics, when the track is queued (and again as it goes on air, if
            that failed). On sends that track&apos;s artist,
            title, album and length to lrclib.net (or to <code>LRCLIB_URL</code>, for a self-hosted
            instance). Only a file within 2 seconds of the track&apos;s length is used, each answer
            is remembered, and your music server&apos;s own timed lyrics always win. Works only
            while the panel is on, and never feeds the DJ&apos;s vocal timing.
          </div>
        </div>
      </div>
    </Card>
  );
}
