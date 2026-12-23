'use client';

// Admin → Music source → Source (#692): where the station's music comes from.
//
// One question, asked the way people think about it: "where is your music?"
// Navidrome, Jellyfin, Plex, an installed plugin or the demo library are
// cards, and the router that serves most of them is an implementation detail.
// Navidrome is one card whether it is reached directly or through the router
// (a setting on that card); several libraries as one station are Combined.
//
// Switching is a deliberate step, never a plain Save: the draft is tested
// first (the controller refuses a source that does not answer anyway, so the
// operator learns why before confirming), then a dialog says what a switch
// does to the library, then the re-link runs with its progress on this page.
//
// What the page must never leave the operator guessing about, each of which
// it once did: that choosing a card changes nothing until Switch is pressed
// (NotOnAir); that a new source can be added to the library instead of
// replacing it; how to get back to what was on air (the controller keeps the
// settings of a source the station leaves, and names the previous selection);
// and that a source reading its library for the first time is not a dead one
// (testSource waits for it).

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Plus, Route } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { adminJson, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage, notify } from '../../../lib/notify';
import { cn } from '../../../lib/cn';
import { V3Alert } from '../../ui/alert';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { Modal } from '../../ui/modal';
import { Button } from '../../ui/button';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Btn, Card, Toggle } from '../ui';
import { NowBanner, type SettingsData } from '../settings/shared';
import { settingsKeys } from '../settings/queries';
import { NavidromeRealPathCard } from '../settings/NavidromeRealPathCard';
import { useHosted } from '../HostedContext';
import type { TaggerState } from '../LibraryTaggingPanel';
import { MUSIC_SOURCES_MAX, type MusicMode, type MusicPluginInfo, type RouterTestResult } from '../../../lib/schemas.generated';
import { NavidromeFields, useNavidromeDraft } from './NavidromeConnection';
import { SourceFields } from './SourceFields';
import { PluginInstall } from './PluginInstall';
import { SourcePicker } from './SourcePicker';
import { TestResultLine } from './TestResultLine';
import { MUSIC_RELINK_KEY, MUSIC_SOURCE_KEY, type MusicSaveResponse, type MusicSourceView } from './queries';
import {
  ADVANCED,
  DIRECT_NAVIDROME,
  blankSource,
  changesTrackIds,
  choiceOf,
  draftDirty,
  isRoutedNavidrome,
  missingFields,
  navidromeFromDirect,
  onAirSources,
  previousDraft,
  seedableSources,
  selectablePlugins,
  selectionLabel,
  selectionPayload,
  sentConfig,
  sourceOptions,
  storedSource,
  withAddedSource,
  type DraftSource,
  type SourceChoice,
  type SourceOption,
} from './sourceDraft';

const num = (n: number) => n.toLocaleString('en-GB');

export function SourceTab({ adminFetch, view, viewError }: { adminFetch: AdminFetch; view: MusicSourceView | undefined; viewError: string | null }) {
  const { hosted, musicUploadUrl, musicLibraryUrl } = useHosted();
  const settingsQuery = useAdminQuery<SettingsData>({
    key: settingsKeys.detail(),
    adminFetch,
    request: (fetcher, signal) => adminJson<SettingsData>(fetcher, '/settings', undefined, signal),
  });

  // SUB/WAVE Cloud hosts the library and wires the connection: nothing to choose.
  if (hosted && musicUploadUrl) {
    return (
      <Card title="Music library" sub="hosted for you">
        <div className="grid gap-[18px]">
          <NowBanner label={<>Music source · Managed by SUB/WAVE Cloud</>}>
            Upload music and it&apos;s picked up within a minute. Sign in with this station&apos;s admin username and password.
          </NowBanner>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="solid">
              <a href={musicUploadUrl} target="_blank" rel="noreferrer">Upload music</a>
            </Button>
            {musicLibraryUrl && (
              <Button asChild variant="outline">
                <a href={musicLibraryUrl} target="_blank" rel="noreferrer">Browse library</a>
              </Button>
            )}
          </div>
        </div>
      </Card>
    );
  }

  const settings = settingsQuery.data;
  if (!view || !settings) {
    const err = viewError ?? (settingsQuery.isError ? errorMessage(settingsQuery.error) : null);
    return <Card title="Source"><div className="text-[13px] text-muted">{err ?? 'Loading…'}</div></Card>;
  }
  return <SourceEditor adminFetch={adminFetch} view={view} settings={settings} />;
}

interface Confirm {
  title: string;
  description: ReactNode;
  details?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  run: () => void;
}

/** What the form is set to: everything a test, a switch and the labels read. */
interface Draft {
  mode: MusicMode;
  /** Several libraries as one station (the Combined card). */
  combined: boolean;
  sources: DraftSource[];
}

// A source reading its library for the first time (a long playlist, a server
// mid-scan) answers the router's probe with `reading`. That is not a failure:
// ask again until it is ready, for about three minutes.
const READ_WAIT_MS = 4_000;
const READ_TRIES = 12;

/** Test one draft source, waiting out a first read. `onReading` gets the tracks read so far. */
async function testSource(
  adminFetch: AdminFetch,
  source: DraftSource,
  plugin: MusicPluginInfo | undefined,
  onReading: (count: number | null) => void,
  alive: () => boolean,
): Promise<RouterTestResult> {
  for (let i = 0; ; i++) {
    let r: RouterTestResult;
    try {
      r = await adminJson<RouterTestResult>(adminFetch, '/settings/music-source/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugin: source.plugin, config: sentConfig(source, plugin) }),
      });
    } catch (err) {
      return { ok: false, state: 'error', error: errorMessage(err) };
    }
    if (!r.reading || !alive()) return r;
    if (i >= READ_TRIES) return { ...r, error: `${r.error ?? 'still reading its library'}. It is taking a while: try again in a minute.` };
    onReading(r.readCount ?? null);
    await new Promise((ok) => setTimeout(ok, READ_WAIT_MS));
  }
}

const readingText = (count: number | null) =>
  `Reading the library for the first time${count !== null ? ` (${num(count)} tracks so far)` : ''}. This can take a minute.`;

function useAlive(): () => boolean {
  const ref = useRef(true);
  useEffect(() => {
    ref.current = true;
    return () => { ref.current = false; };
  }, []);
  return () => ref.current;
}

function SourceEditor({ adminFetch, view, settings }: { adminFetch: AdminFetch; view: MusicSourceView; settings: SettingsData }) {
  const qc = useQueryClient();
  const alive = useAlive();
  const plugins = view.router?.plugins ?? [];
  const nav = useNavidromeDraft(settings.navidrome, adminFetch);
  const navidromePlugin = plugins.find((p) => p.name === DIRECT_NAVIDROME && !p.error);
  // A fresh router Navidrome source starts from the station's own connection.
  const freshSource = (plugin: MusicPluginInfo | undefined): DraftSource =>
    plugin?.name === DIRECT_NAVIDROME ? navidromeFromDirect(plugin, settings.navidrome) : blankSource(plugin);
  // A source's settings: the ones on file (live, or kept from before a switch),
  // else a fresh form. A direct-Navidrome station's connection is the truth for
  // its routed twin, whatever an older routed copy says.
  const sourceFor = (name: string): DraftSource => {
    const fresh = () => freshSource(plugins.find((p) => p.name === name));
    if (name === DIRECT_NAVIDROME && view.mode === 'navidrome' && settings.navidrome?.url) return fresh();
    return storedSource(view, name) ?? fresh();
  };

  // Draft, seeded from the saved selection once (and again after a save);
  // a health refetch must not clobber what the operator is typing. Sources
  // wait for an answer carrying the router's manifests (seedableSources).
  const [mode, setMode] = useState<MusicMode | null>(null);
  const [combined, setCombined] = useState(false);
  const [sources, setSources] = useState<DraftSource[]>([]);
  const [sourcesSeeded, setSourcesSeeded] = useState(false);
  useEffect(() => {
    if (mode === null) {
      setMode(view.mode);
      setCombined(choiceOf(view) === ADVANCED);
    }
    const seed = sourcesSeeded ? null : seedableSources(view);
    if (seed) {
      setSources(seed);
      setSourcesSeeded(true);
    }
  }, [view, mode, sourcesSeeded]);

  const [phase, setPhase] = useState<'idle' | 'testing' | 'saving'>('idle');
  const [reading, setReading] = useState<{ label: string; count: number | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [installing, setInstalling] = useState(false);

  const savedChoice = choiceOf(view);
  const onAirLabel = selectionLabel(view, plugins);
  const draft: Draft = { mode: mode ?? view.mode, combined, sources };

  // Everything read off a draft, in one place: the form's own draft and the
  // "switch back" one go through the same test, confirmation and save.
  const describe = (d: Draft) => {
    const navTarget = d.mode === 'navidrome';
    const choice: SourceChoice = navTarget ? DIRECT_NAVIDROME : d.combined ? ADVANCED : choiceOf({ mode: 'router', merge: false, sources: d.sources });
    // One source left in a combined set is that source alone, unless the
    // station was saved that way (an older save could be).
    const merge = !navTarget && d.combined && (d.sources.length > 1 || view.merge);
    const idsChange = changesTrackIds(view, d.mode, navTarget ? [] : d.sources, plugins, settings.navidrome?.url);
    const missing = navTarget
      ? nav.missing()
      : !d.sources.length || d.sources.some((s) => !s.plugin)
        ? 'Choose a source'
        : (() => {
            const m = d.sources.flatMap((s) => missingFields(s, plugins.find((p) => p.name === s.plugin)).map((f) => f.label));
            return m.length ? `Still needed: ${m.join(', ')}` : null;
          })();
    return {
      navTarget,
      choice,
      merge,
      idsChange,
      missing,
      label: selectionLabel({ mode: d.mode, sources: d.sources }, plugins),
      dirty: navTarget ? view.mode !== 'navidrome' || nav.dirty : draftDirty(view, 'router', merge, d.sources),
      isSwitch: view.mode !== d.mode || choice !== savedChoice || idsChange,
    };
  };
  const now = describe(draft);
  const { choice, navTarget } = now;
  const routedNavidrome = !navTarget && choice === DIRECT_NAVIDROME;

  const options = useMemo(() => {
    const base = sourceOptions(view.router ? view.router.plugins : null, view.routerError);
    // Combined is a card only while it is on air or chosen; otherwise a button below.
    const adv: SourceOption = { id: ADVANCED, label: 'Combined', blurb: 'Several libraries served as one station.' };
    return savedChoice === ADVANCED || choice === ADVANCED ? [...base, adv] : base;
  }, [view, savedChoice, choice]);

  const onAirProblem = view.mode === 'router'
    ? (!view.router ? view.routerError ?? 'router unreachable' : view.router.active.find((a) => a.health.state !== 'healthy')?.health.error ?? null)
    : null;

  // The library on air as router sources: what a combined set starts from.
  const onAir = onAirSources(view, plugins, settings.navidrome);

  const pick = (id: SourceChoice) => {
    setProblem(null);
    if (id === DIRECT_NAVIDROME) {
      setCombined(false);
      // The card is Navidrome either way; it opens on the connection in use.
      if (isRoutedNavidrome(view)) {
        setMode('router');
        setSources(view.sources);
      } else setMode('navidrome');
      return;
    }
    setMode('router');
    if (id === ADVANCED) {
      setCombined(true);
      const first = selectablePlugins(plugins)[0];
      setSources(savedChoice === ADVANCED ? view.sources : onAir.length ? onAir : [freshSource(first)]);
      return;
    }
    setCombined(false);
    setSources([sourceFor(id)]);
  };

  /** Navidrome's own setting: reach it directly, or through the router's Navidrome plugin. */
  const routeNavidrome = (on: boolean) => {
    setProblem(null);
    setCombined(false);
    if (on) {
      setMode('router');
      setSources([sourceFor(DIRECT_NAVIDROME)]);
    } else setMode('navidrome');
  };

  // "Add to my library": the chosen source joins what is on air, as a combined
  // set, instead of replacing it.
  const adding: DraftSource | null = choice === ADVANCED || choice === savedChoice
    ? null
    : navTarget ? (navidromePlugin ? sourceFor(DIRECT_NAVIDROME) : null) : sources[0] ?? null;
  const canAdd = !!adding && !!view.router && onAir.length > 0 && onAir.length < MUSIC_SOURCES_MAX && !onAir.some((s) => s.plugin === adding.plugin);
  const addToLibrary = () => {
    if (!adding) return;
    setProblem(null);
    setMode('router');
    setCombined(true);
    setSources(withAddedSource(onAir, adding));
  };

  const reload = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: MUSIC_SOURCE_KEY }),
      qc.invalidateQueries({ queryKey: settingsKeys.detail() }),
    ]);
    // Re-seed from what was saved: secrets come back blank (stored), so the
    // typed ones would otherwise read as unsaved forever.
    setMode(null);
    setSourcesSeeded(false);
  };

  const commit = async (d: Draft) => {
    const x = describe(d);
    setPhase('saving');
    setProblem(null);
    try {
      if (x.navTarget) {
        if (nav.dirty && !nav.allEnv) {
          const r = await nav.persist();
          if (!r.ok) return setProblem(r.error ?? 'Could not save the Navidrome connection');
        }
        if (view.mode !== 'navidrome') {
          const res = await adminJson<MusicSaveResponse>(adminFetch, '/settings/music-source', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'navidrome' }),
          });
          if (!res.ok) return setProblem(res.error || 'The station could not switch to Navidrome');
          notify.ok(res.reconcile ? 'Playing from Navidrome — re-linking your library' : 'Playing from Navidrome');
        } else {
          notify.ok('Navidrome connection saved');
        }
      } else {
        const res = await adminJson<MusicSaveResponse>(adminFetch, '/settings/music-source', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(selectionPayload('router', x.merge, d.sources, plugins)),
        });
        if (!res.ok) return setProblem(res.error || 'The router could not use this source');
        notify.ok(
          res.reconcile === 'started' ? `Playing from ${x.label} — re-linking your library`
            : res.reconcile === 'pending' ? `Playing from ${x.label} — your library is re-linked after the running tagger finishes`
              : `Playing from ${x.label}`,
        );
      }
      await reload();
      await qc.invalidateQueries({ queryKey: MUSIC_RELINK_KEY });
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setPhase('idle');
    }
  };

  const consequences = (d: Draft, songs: number | null): Confirm => {
    const x = describe(d);
    return {
      title: `Switch the station to ${x.label}?`,
      description: x.idsChange
        ? `The station starts playing from ${x.label} right away${songs !== null ? ` (${num(songs)} songs)` : ''}. Every track gets a new id, so SUB/WAVE re-links your library to it.`
        : `The station starts playing from ${x.label} right away. Track ids stay the same, so nothing needs re-linking.`,
      details: x.idsChange ? (
        <ul className="mt-3 grid list-disc gap-1.5 pl-5 text-[12.5px] leading-[1.5] text-muted">
          <li>Mood tags, analysis, likes and the blocklist move across by artist, title, album and length, in the background. Progress shows on this page.</li>
          <li>Tracks {x.label} doesn&apos;t have are kept out of picks, not deleted. Remove them from Library when you&apos;re sure; switching back brings them back.</li>
          <li>{onAirLabel}&apos;s settings stay on file, and this page offers the way back.</li>
          <li>Playlists kept on the station come along. Show pins and recipes for the old server&apos;s playlists need re-picking; they are kept, so they work again if you switch back.</li>
        </ul>
      ) : undefined,
      confirmLabel: `Switch to ${x.label}`,
      run: () => void commit(d),
    };
  };

  const start = async (d: Draft) => {
    const x = describe(d);
    setProblem(null);
    if (x.missing) return setProblem(x.missing);
    setPhase('testing');
    try {
      if (x.navTarget) {
        const t = await nav.test();
        if (!t.ok) {
          if (!x.isSwitch) {
            // Editing the live connection: Navidrome may simply not be up yet.
            setConfirm({
              title: 'Navidrome is not answering',
              description: `${t.error || 'No answer'}. Save the connection anyway? The station keeps trying it.`,
              confirmLabel: 'Save anyway',
              danger: true,
              run: () => void commit(d),
            });
            return;
          }
          return setProblem(`Navidrome is not answering: ${t.error || 'no answer'}. The station stays on ${onAirLabel}.`);
        }
        return x.isSwitch ? setConfirm(consequences(d, null)) : void commit(d);
      }
      let songs: number | null = 0;
      for (const s of d.sources) {
        const label = selectionLabel({ mode: 'router', sources: [s] }, plugins);
        const r = await testSource(adminFetch, s, plugins.find((p) => p.name === s.plugin), (count) => setReading({ label, count }), alive);
        if (!alive()) return;
        setReading(null);
        if (!r.ok) {
          return setProblem(`${label} is not ${r.reading ? 'ready' : 'answering'}: ${r.error || r.state}. The station stays on ${onAirLabel}.`);
        }
        songs = songs !== null && r.stats ? songs + r.stats.songs : null;
      }
      return x.isSwitch ? setConfirm(consequences(d, songs)) : void commit(d);
    } finally {
      setReading(null);
      setPhase((p) => (p === 'testing' ? 'idle' : p));
    }
  };

  // The way back to what the station played before, while nothing else is being edited.
  const back = now.dirty || choice !== savedChoice ? null : previousDraft(view, view.router ? plugins : null);
  const switchBack = () => {
    if (!back) return;
    const d: Draft = { mode: back.mode, combined: back.mode === 'router' && choiceOf(back) === ADVANCED, sources: back.sources };
    // Show the form what is being switched to, then test and confirm it.
    setMode(d.mode);
    setCombined(d.combined);
    if (d.mode === 'router') setSources(d.sources);
    void start(d);
  };

  const routingToggle = navidromePlugin && view.router ? (
    <details className="card group" open={routedNavidrome}>
      <summary className="cursor-pointer px-4 py-3 font-mono text-[11px] font-bold tracking-[0.12em] uppercase">
        Advanced · connection
      </summary>
      <div className="grid gap-2 border-t border-[color-mix(in_oklab,var(--ink)_20%,transparent)] p-4">
        <div className="flex items-center gap-3">
          <Toggle on={routedNavidrome} ariaLabel="Serve Navidrome through the music router" onClick={() => routeNavidrome(!routedNavidrome)} />
          <span className="text-[13px]">Serve Navidrome through the music router</span>
        </div>
        <div className="field-hint">
          The same server and the same track ids either way, so tags, likes and the blocklist stay put and nothing
          re-links. The direct connection is one hop shorter; the router is what lets Navidrome share the station
          with another library.
        </div>
      </div>
    </details>
  ) : null;

  return (
    <div className="grid gap-4">
      <RelinkCard adminFetch={adminFetch} label={onAirLabel} />

      {view.router?.configError && view.mode === 'router' && (
        <V3Alert tone="error" title="the router refused the saved selection">
          {view.router.configError} — it kept serving the previous one. Fix the source below and save again.
        </V3Alert>
      )}
      {!view.router && view.mode === 'router' && (
        <V3Alert tone="error" title="music router unreachable">
          <p>{view.routerError}</p>
          <p className="mt-2">
            The router ships with SUB/WAVE as the <code>router</code> service. Start it with{' '}
            <code>docker compose up -d router</code> (or <code>subwave start</code>), then reload this page.
          </p>
        </V3Alert>
      )}

      <Card
        title="Where is your music?"
        sub="pick the library the DJ plays from"
        right={
          <Btn sm onClick={() => setInstalling(true)} className="gap-2">
            <Plus size={14} aria-hidden="true" />
            Install a plugin
          </Btn>
        }
      >
        <div className="grid gap-3">
          <SourcePicker
            options={options}
            value={choice}
            onChange={pick}
            onAir={savedChoice}
            onAirProblem={onAirProblem}
            trailing={<InstallPluginTile onClick={() => setInstalling(true)} />}
          />
          {choice !== ADVANCED && savedChoice !== ADVANCED && view.router && (
            <div>
              <Btn sm onClick={() => pick(ADVANCED)} className="gap-2">
                <Route size={14} aria-hidden="true" />
                Combine libraries into one station
              </Btn>
            </div>
          )}
          {back && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[color-mix(in_oklab,var(--ink)_20%,transparent)] pt-3 text-[12.5px] leading-[1.5] text-muted">
              <span className="min-w-0 flex-1">
                Before this, the station played from <b className="text-ink">{back.label}</b>. Its settings are still on file.
              </span>
              <Btn sm onClick={switchBack} disabled={phase !== 'idle'}>Switch back to {back.label}…</Btn>
            </div>
          )}
        </div>
      </Card>

      {now.isSwitch && (
        <NotOnAir
          target={now.label}
          onAir={onAirLabel}
          combined={choice === ADVANCED}
          sameLibrary={!now.idsChange}
          onAdd={canAdd ? addToLibrary : undefined}
          addLabel={adding ? selectionLabel({ mode: 'router', sources: [adding] }, plugins).replace(/ via router$/, '') : ''}
        />
      )}

      {navTarget ? (
        <>
          <Card title="Navidrome" sub="url · credentials">
            <NavidromeFields draft={nav} />
          </Card>
          <details className="card group">
            <summary className="cursor-pointer px-4 py-3 font-mono text-[11px] font-bold tracking-[0.12em] uppercase">
              Advanced · real file paths
            </summary>
            <div className="border-t border-[color-mix(in_oklab,var(--ink)_20%,transparent)] p-3">
              <NavidromeRealPathCard adminFetch={adminFetch} />
            </div>
          </details>
          {routingToggle}
        </>
      ) : choice === ADVANCED ? (
        <CombinedSources plugins={plugins} sources={sources} setSources={setSources} sourceFor={sourceFor} adminFetch={adminFetch} />
      ) : sources[0] ? (
        <>
          <PluginSourceCard
            plugins={plugins}
            source={sources[0]}
            sub={routedNavidrome ? 'through the music router' : undefined}
            onChange={(s) => setSources([s])}
            adminFetch={adminFetch}
          />
          {routedNavidrome && routingToggle}
        </>
      ) : null}

      {(now.dirty || problem || reading) && (
        <ActionBar
          note={problem
            ?? (reading ? `${reading.label}: ${readingText(reading.count)} The station is unchanged.`
              : now.isSwitch
                ? `The station plays from ${onAirLabel} until you switch. Switching tests the connection first.`
                : 'Changes apply immediately — no restart.')}
          problem={!!problem}
          label={reading ? 'Reading the library…' : phase === 'testing' ? 'Testing…' : phase === 'saving' ? 'Switching…' : now.isSwitch ? `Switch to ${now.label}…` : 'Save changes'}
          busy={phase !== 'idle'}
          disabled={!now.dirty}
          onClick={() => void start(draft)}
        />
      )}

      <InstallPluginModal open={installing} onOpenChange={setInstalling} adminFetch={adminFetch} onRescanned={reload} routerUp={!!view.router} />

      {confirm && (
        <V3AlertDialog
          open
          onOpenChange={(open) => { if (!open) setConfirm(null); }}
          title={confirm.title}
          description={confirm.description}
          details={confirm.details}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onConfirm={() => { const run = confirm.run; setConfirm(null); run(); }}
        />
      )}
    </div>
  );
}

// Choosing a card changes nothing on air, and the form used to leave that to a
// note in the bar at the bottom of the page. This says it where the eye is,
// and offers the other thing a new source can be: an addition, not a swap.
function NotOnAir({ target, onAir, combined, sameLibrary, onAdd, addLabel }: { target: string; onAir: string; combined: boolean; sameLibrary: boolean; onAdd?: () => void; addLabel: string }) {
  return (
    <div role="status" className="card grid gap-3 border-l-[3px] border-l-[var(--accent)] px-4 py-3">
      <p className="m-0 text-[12.5px] leading-[1.5]">
        <b>{target} is not on air yet.</b> The station keeps playing from {onAir} until you press{' '}
        <b>Switch to {target}…</b> at the bottom of this page.{' '}
        {sameLibrary
          ? 'It is the same library with the same track ids, so nothing re-links.'
          : combined
          ? 'These libraries will then play together as one station.'
          : `That replaces the library: only ${target} plays, and ${onAir}'s tracks are held with their tags, not deleted.`}
      </p>
      {onAdd && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] leading-[1.5] text-muted">
          <span className="min-w-0 flex-1">Want both? Add {addLabel} to {onAir} instead, and the station plays from the two as one library.</span>
          <Btn sm onClick={onAdd}>Add to my library instead</Btn>
        </div>
      )}
    </div>
  );
}

function ActionBar({ note, problem, label, busy, disabled, onClick }: { note: string; problem: boolean; label: string; busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 border border-ink bg-bar px-4 py-3 shadow-[0_6px_24px_color-mix(in_oklab,var(--ink)_18%,transparent)]">
      <span role={problem ? 'alert' : undefined} className={cn('min-w-0 flex-1 text-[12.5px] leading-[1.5]', problem ? 'text-[var(--danger)]' : 'text-muted')}>
        {note}
      </span>
      <Btn tone="accent" onClick={onClick} disabled={busy || disabled} className="w-full sm:w-auto">{label}</Btn>
    </div>
  );
}

// ── one router source ──

function PluginSourceCard({ plugins, source, sub, onChange, adminFetch }: { plugins: MusicPluginInfo[]; source: DraftSource; sub?: string; onChange: (s: DraftSource) => void; adminFetch: AdminFetch }) {
  const plugin = plugins.find((p) => p.name === source.plugin);
  if (!plugin) return null;
  return (
    <Card title={plugin.name === 'mock' ? 'Demo library' : plugin.label} sub={sub ?? (plugin.builtin ? 'built in' : `installed plugin · ${plugin.version}`)}>
      <div className="grid gap-[18px]">
        {plugin.homepage && (
          <div className="field-hint">
            <a href={plugin.homepage} target="_blank" rel="noopener noreferrer" className="underline">{plugin.homepage}</a>
          </div>
        )}
        <SourceFields plugin={plugin} source={source} idPrefix="src0" onChange={(config) => onChange({ ...source, config })} />
        <TestButton adminFetch={adminFetch} source={source} plugin={plugin} />
      </div>
    </Card>
  );
}

function TestButton({ adminFetch, source, plugin }: { adminFetch: AdminFetch; source: DraftSource; plugin: MusicPluginInfo | undefined }) {
  const alive = useAlive();
  const [testing, setTesting] = useState(false);
  const [reading, setReading] = useState<number | null | undefined>(undefined);
  const [result, setResult] = useState<RouterTestResult | null>(null);
  useEffect(() => setResult(null), [source.plugin]);
  const test = async () => {
    setTesting(true);
    setResult(null);
    setReading(undefined);
    const r = await testSource(adminFetch, source, plugin, setReading, alive);
    if (!alive()) return;
    setResult(r);
    setReading(undefined);
    setTesting(false);
  };
  return (
    <div className="field">
      <div><Btn sm onClick={test} disabled={testing}>{reading !== undefined ? 'Reading the library…' : testing ? 'Testing…' : 'Test connection'}</Btn></div>
      {reading !== undefined && (
        <div role="status" className="mt-2 max-w-[560px] border border-[color-mix(in_oklab,var(--ink)_35%,transparent)] bg-[var(--ink-softer)] px-3 py-2 text-[11px] leading-[1.6] text-muted">
          {readingText(reading)} Nothing is wrong, and nothing on air changes.
        </div>
      )}
      {result && (
        <TestResultLine
          ok={result.ok}
          text={result.ok
            ? `Connected${result.stats ? ` — ${num(result.stats.songs)} songs, ${num(result.stats.albums)} albums, ${num(result.stats.artists)} artists` : ''}`
            : result.error || result.state}
        />
      )}
    </div>
  );
}

// ── Combined: several sources served as one station ──

function CombinedSources({ plugins, sources, setSources, sourceFor, adminFetch }: {
  plugins: MusicPluginInfo[];
  sources: DraftSource[];
  setSources: (s: DraftSource[]) => void;
  sourceFor: (name: string) => DraftSource;
  adminFetch: AdminFetch;
}) {
  const choices = selectablePlugins(plugins);
  const update = (i: number, next: DraftSource) => setSources(sources.map((s, j) => (j === i ? next : s)));
  const full = sources.length >= Math.min(choices.length, MUSIC_SOURCES_MAX);
  return (
    <>
      <Card title="Combined library" sub="several libraries, one station">
        <div className="field-hint">
          The station plays from every source below as one library. Lists are interleaved, and each track still
          streams from the server it lives on. Nothing is de-duplicated, so an album two sources hold appears twice. New playlists are kept on the station, so they can mix sources.
          Every source must answer for the station to switch. Combining is still experimental.
        </div>
      </Card>
      {sources.map((source, i) => {
        const plugin = plugins.find((p) => p.name === source.plugin);
        return (
          <Card
            key={i}
            title={`Source ${i + 1}`}
            sub={plugin?.description || 'pick a source'}
            right={sources.length > 1 ? <Btn sm onClick={() => setSources(sources.filter((_, j) => j !== i))}>Remove</Btn> : undefined}
          >
            <div className="grid gap-[18px]">
              <Select value={source.plugin} onValueChange={(name: string) => update(i, sourceFor(name))}>
                <SelectTrigger className="w-[320px] max-w-full" aria-label="Music source plugin">
                  <SelectValue placeholder="Choose a source…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {choices.map((p) => (
                      <SelectItem key={p.name} value={p.name} disabled={sources.some((s, j) => j !== i && s.plugin === p.name)}>
                        {p.name === 'mock' ? 'Demo library' : p.label}{p.builtin ? '' : ' — installed plugin'}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {plugin && <SourceFields plugin={plugin} source={source} idPrefix={`src${i}`} onChange={(config) => update(i, { ...source, config })} />}
              {plugin && <TestButton adminFetch={adminFetch} source={source} plugin={plugin} />}
            </div>
          </Card>
        );
      })}
      <div>
        <Btn
          sm
          disabled={full}
          onClick={() => {
            const next = choices.find((p) => !sources.some((s) => s.plugin === p.name));
            if (next) setSources([...sources, sourceFor(next.name)]);
          }}
        >
          Add another source
        </Btn>
      </div>
    </>
  );
}

// ── installing a plugin ──
//
// "My server is not here" is the moment an operator needs this, so the way in
// sits where they are looking: a tile at the end of the source cards, and a
// button on the card's head. It was a small link under the cards, and was
// missed. The install itself is a modal: it is a task with its own steps
// (fetch, review, install), not a setting of the source being edited behind it.

function InstallPluginTile({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex min-h-[112px] cursor-pointer flex-col gap-1.5 border border-dashed border-[color-mix(in_oklab,var(--ink)_55%,transparent)] px-4 pt-3.5 pb-3 text-left transition-colors hover:border-solid hover:border-ink',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50',
      )}
    >
      <span className="flex items-center gap-2 font-mono text-[13px] font-bold tracking-[0.08em] text-[color:var(--accent)] uppercase">
        <Plus size={15} aria-hidden="true" />
        Install a plugin
      </span>
      <span className="text-[12.5px] leading-[1.45] text-muted">
        Don&apos;t see your server? Add another kind of source from GitHub. You review it before it runs.
      </span>
    </button>
  );
}

function InstallPluginModal({ open, onOpenChange, adminFetch, onRescanned, routerUp }: { open: boolean; onOpenChange: (open: boolean) => void; adminFetch: AdminFetch; onRescanned: () => Promise<void>; routerUp: boolean }) {
  const [rescanning, setRescanning] = useState(false);
  const rescan = async () => {
    setRescanning(true);
    try {
      await adminJson(adminFetch, '/settings/music-source/rescan', { method: 'POST' });
      notify.ok('Plugins rescanned');
      await onRescanned();
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setRescanning(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Install a source plugin"
      sub="from GitHub, after you review it"
      width={680}
      footer={
        <div className="flex w-full flex-wrap items-center gap-3 text-[12px] leading-[1.5] text-muted">
          <span className="min-w-0 flex-1">Copied a plugin into <code>state/router/plugins/</code> by hand, or with the CLI? Rescan to load it.</span>
          <Btn sm onClick={rescan} disabled={rescanning || !routerUp}>{rescanning ? 'Rescanning…' : 'Rescan plugins'}</Btn>
        </div>
      }
    >
      {open && <PluginInstall adminFetch={adminFetch} routerUp={routerUp} onChanged={onRescanned} />}
    </Modal>
  );
}

// ── the re-link after a switch ──

function RelinkCard({ adminFetch, label }: { adminFetch: AdminFetch; label: string }) {
  const q = useAdminQuery<{ tagger: TaggerState }>({
    key: MUSIC_RELINK_KEY,
    adminFetch,
    staleTime: 0,
    refetchInterval: (query) => {
      const t = query.state.data?.tagger;
      return t?.switchPending || t?.running ? 3_000 : 30_000;
    },
    request: (fetcher, signal) => adminJson<{ tagger: TaggerState }>(fetcher, '/library/tagger', undefined, signal),
  });
  const t = q.data?.tagger;
  if (!t) return null;
  const held = t.heldRows ?? 0;
  if (t.switchPending) {
    const p = t.running ? t.progress : null;
    const pct = p?.total ? Math.min(100, Math.round(((p.done ?? 0) / p.total) * 100)) : null;
    return (
      <div role="status" className="card grid gap-2 border-l-[3px] border-l-[var(--accent)] px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong className="font-mono text-[11px] tracking-[0.12em] uppercase">Re-linking your library to {label}</strong>
          <span className="font-mono text-[11px] text-muted">
            {p ? `${p.label}${p.total ? ` · ${num(p.done ?? 0)} / ${num(p.total)}` : '…'}` : t.running ? 'waiting for the run going now' : t.switchAwaitingScan ? `waiting for ${label} to finish scanning` : 'starting in a moment'}
          </span>
        </div>
        {/* No value while the phase has no total: an indeterminate bar. */}
        <progress
          aria-hidden
          max={100}
          value={pct ?? undefined}
          className={cn(
            'h-1.5 w-full appearance-none overflow-hidden border-0 bg-[color-mix(in_oklab,var(--ink)_12%,transparent)]',
            '[&::-moz-progress-bar]:bg-[var(--accent)] [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-[var(--accent)]',
            pct === null && 'animate-pulse',
          )}
        />
        <p className="m-0 text-[12px] leading-[1.5] text-muted">
          {t.switchAwaitingScan && !t.running
            ? `${label} is still reading its library, so only part of it could be matched. The rest is matched once its scan finishes.`
            : `The station already plays from ${label}. Tags, analysis, likes and the blocklist follow each track as it is matched.`}
        </p>
      </div>
    );
  }
  if (held > 0) {
    return (
      <div role="status" className="card flex flex-wrap items-center gap-3 border-l-[3px] border-l-[var(--warn,var(--accent))] px-4 py-3">
        <p className="m-0 min-w-0 flex-1 text-[12.5px] leading-[1.5]">
          <b>{num(held)} library track{held === 1 ? ' is' : 's are'} not on {label}.</b> They&apos;re kept out of picks with
          their tags, in case you switch back. Remove them from Library when you&apos;re sure.
        </p>
        <Link href="/admin/library" className="font-mono text-[11px] font-bold tracking-[0.1em] uppercase underline underline-offset-2">
          Review in Library →
        </Link>
      </div>
    );
  }
  return null;
}
