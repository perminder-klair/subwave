'use client';

// Settings → Stems, the card that holds the one switch (`transitions.stemMixes`,
// controller settings/stem-mixes.ts). The station decides for each pair of
// songs; the one say an operator has is which mix it tries first
// (`transitions.stemMixFirst`). Turning it on also turns on whole-track beat
// grids (the controller does it in the same save), and says so first; the notes above it read the SAVED settings, never the unsaved form.
import { useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Btn, Card, Seg } from '../ui';
import { NowBanner, type FormState, type SettingsData } from './shared';
import { fmtGb, stemBudgetImpact, type StemUsageResponse } from './stem-budget';

const ON_OFF = [{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }];

/** Whether switching on has something to say first: grids it will turn on. */
export function asksAboutGrids(saved: SettingsData['values'] | undefined): boolean {
  return saved?.audio?.wholeTrackBeatGrids !== true;
}

export type StemNote = 'moved' | 'grids-off' | null;

/** The one note above the switch, from the saved settings. Paused first: it is
 *  the one that stops the mixes. */
export function stemNote(saved: SettingsData['values'] | undefined): StemNote {
  if (saved?.transitions?.stemMixes !== true) return null;
  if (saved.audio?.wholeTrackBeatGrids !== true) return 'grids-off';
  return saved.transitions.stemMixesNotice === true ? 'moved' : null;
}

export default function StemMixesCard({ saved, form, setForm, usage, busy, onTurnOnGrids, onDismissNotice }: {
  saved: SettingsData['values'] | undefined;
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState | null>>;
  usage: StemUsageResponse | undefined;
  busy: boolean;
  onTurnOnGrids: () => void;
  onDismissNotice: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const t = form.transitions;
  const set = (patch: Partial<FormState['transitions']>) =>
    setForm(f => (f ? { ...f, transitions: { ...f.transitions, ...patch } } : f));
  // A mix is made for a known pair, so switching on takes pair-aware with it.
  const turnOn = () => set({ stemMixes: true, pairDrain: true });
  const note = stemNote(saved);
  const budgetGb = Number(t.stemCacheGb);
  const impact = stemBudgetImpact(usage?.usage, budgetGb);

  return (
    <Card title="Stem mixes" sub="Splits songs into drums, bass, vocals and the rest, so one can hand over to the next a part at a time.">
      <div className="grid gap-3">
        {note === 'moved' && (
          <NowBanner label="Your stems moved to the new system">
            The older Legacy blends are gone, so this station now uses Stem mixes. Whole-track beat grids are
            on too, because the mixes need them. Your old stem files are still on disk, and you can delete them below.
            <span className="mt-2 block"><Btn sm disabled={busy} onClick={onDismissNotice}>Got it</Btn></span>
          </NowBanner>
        )}
        {note === 'grids-off' && (
          <NowBanner label="Stem mixes are paused">
            Whole-track beat grids are off, and the mixes use them to line songs up. Every song change gets the normal
            transition until they are on.
            <span className="mt-2 block"><Btn sm disabled={busy} onClick={onTurnOnGrids}>Turn on beat grids</Btn></span>
          </NowBanner>
        )}

        <div className="field">
          <Label>Stem mixes</Label>
          <Seg
            aria-label="Stem mixes"
            options={ON_OFF}
            value={t.stemMixes ? 'on' : 'off'}
            onChange={id => {
              if (id === 'off') set({ stemMixes: false });
              else if (saved?.transitions?.stemMixes !== true && asksAboutGrids(saved)) setConfirming(true);
              else turnOn();
            }}
          />
          <div className="field-hint">
            The station matches the tempo of two songs and mixes them by part, with a Stem Blend or Stem Beats. A pair
            that suits neither gets the normal transition. While this is on, the DJ also leans towards songs close in
            tempo to the one before. Needs the heavy analyzer and a presenter in DJ mode. Applies live.
          </div>
        </div>

        {t.stemMixes && (
          <div className="field">
            <Label>Try first</Label>
            <Seg
              aria-label="Try first"
              options={[{ id: 'blend', label: 'Stem Blend' }, { id: 'beats', label: 'Stem Beats' }]}
              value={t.stemMixFirst}
              onChange={id => set({ stemMixFirst: id === 'beats' ? 'beats' : 'blend' })}
            />
            <div className="field-hint">
              Which mix a pair that suits both gets. The other one is the backup. Stem Beats is a longer mix built on
              the beat, made with dance music in mind, and it takes the analyzer a minute or more, so a pair with too
              little time left gets a Stem Blend instead. Applies live, from the next pair.
            </div>
          </div>
        )}

        <div className="field">
          <Label>Pair-aware transitions</Label>
          <Seg
            aria-label="Pair-aware transitions"
            options={ON_OFF}
            value={t.pairDrain ? 'on' : 'off'}
            onChange={id => set({ pairDrain: id === 'on' })}
          />
          <div className="field-hint">
            Holds each pick until the next one is known, so a DJ-mode crossfade is sized for the real pair. Off hands
            each pick over at once, and stem mixes stop with it. Applies live.
          </div>
        </div>

        {t.stemMixes && <>
          <div className="field">
            <Label>Blend shapes</Label>
            <div className="grid gap-2">
              {([['loopTighten', 'Loop tighten', 'Repeats the outgoing loop bar, then its half and quarter, into the incoming downbeat.'],
                ['drumBandSplit', 'Drum band split', 'Keeps the outgoing hats while the incoming kick arrives.'],
                ['filteredExit', 'Filtered exit', 'The outgoing leaves through a high-pass sweep on its last bar.'],
                ['heldVocal', 'Held vocal', 'The outgoing voice rides over an instrumental incoming intro, keys agreeing.'],
                ['harmonicSustain', 'Harmonic sustain', 'The outgoing other stem holds while incoming drums and bass take over.']] as const).map(([key, label, hint]) => (
                <div key={key} className="flex items-start gap-2">
                  <input
                    id={`stem-shape-${key}`}
                    type="checkbox"
                    className="mt-1"
                    checked={t.stemBlendShapes[key]}
                    onChange={e => set({ stemBlendShapes: { ...t.stemBlendShapes, [key]: e.target.checked } })}
                  />
                  <label htmlFor={`stem-shape-${key}`} className="grid gap-0.5 text-sm">
                    <span>{label}</span>
                    <span className="opacity-70">{hint}</span>
                  </label>
                </div>
              ))}
            </div>
            <div className="field-hint">
              Each shape is off by default, so an upgrade airs the same blends as before. The shape a pair
              gets is chosen from its measured key distance, singing and incoming vocal runway.
            </div>
          </div>

          <div className="field">
            <Label>Pick-time</Label>
            <Seg
              aria-label="Pick-time"
              options={[{ id: 'cpu', label: 'CPU' }, { id: 'gpu', label: 'GPU (CUDA)' }]}
              value={t.beatGridPickTimeDevice}
              onChange={id => set({ beatGridPickTimeDevice: id === 'gpu' ? 'gpu' : 'cpu' })}
            />
            <div className="field-hint">
              Where a song is split and measured once it is picked. CPU keeps that off CUDA, even with a GPU analyzer.
              GPU uses CUDA when available: allow about 1.3 GiB of free GPU memory. Quiet-only analysis pauses
              automatic pick-time processing for either choice.
            </div>
            {saved?.audio?.analyzeQuietOnly === true && (
              <div className="field-hint text-destructive" role="status">
                Quiet-only analysis is on in Library settings. Pick-time processing is paused.
              </div>
            )}
          </div>

          <div className="field">
            <Label>Keep stems for reuse</Label>
            <Seg
              aria-label="Keep stems for reuse"
              options={ON_OFF}
              value={t.cacheNewStyleStems ? 'on' : 'off'}
              onChange={id => set({ cacheNewStyleStems: id === 'on' })}
            />
            <div className="field-hint">
              Stem mixes work with this off. On, the parts of each song a mix used are kept on disk, within the budget
              below, which can make a later mix of the same song quicker.
            </div>
          </div>
        </>}

        {(t.stemMixes || impact || (usage?.usage?.bytes ?? 0) > 0) && (
          <div className="field">
            <Label>Stem cache budget</Label>
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <Input
                className="mono-num w-28"
                aria-label="Stem cache budget (GB)"
                type="number"
                step={1}
                min={1}
                max={1000}
                value={t.stemCacheGb}
                onChange={(e: ChangeEvent<HTMLInputElement>) => set({ stemCacheGb: e.target.value })}
              />
              <span className="text-sm opacity-70">GB</span>
            </div>
            {impact && (
              <div className="field-hint text-destructive" role="status">
                This budget is below what the cache holds: the next hourly sweep deletes about{' '}
                <strong>{fmtGb(impact.deleteBytes)}</strong> of old stems, those of
                ~{impact.deleteTracks.toLocaleString('en-GB')} tracks, keeping
                ~{impact.keepTracks.toLocaleString('en-GB')}.
              </div>
            )}
            <div className="field-hint">
              Disk space for stems, old ones included (1&ndash;1,000&nbsp;GB). With no room left, a mix is still made and
              its stems are not kept.
            </div>
          </div>
        )}
      </div>

      <V3AlertDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Turn on Stem mixes?"
        description="This also turns on whole-track beat grids, which the mixes use to line songs up. The analyzer prepares them in the background, using your CPU or GPU, and you can pause that in Library settings. Nothing changes until you save."
        confirmLabel="Turn on"
        cancelLabel="Cancel"
        onConfirm={turnOn}
      />
    </Card>
  );
}
