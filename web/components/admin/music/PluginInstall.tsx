'use client';

// Admin → Music source → Source: install a source plugin from the page.
//
// A plugin is code that runs in the router, so nothing here installs in one
// step. A GitHub link is FETCHED into quarantine, where the router cannot load
// it; the page then shows what arrived (name, version, files, the commit to
// read on GitHub, one digest of the content), and only INSTALL, confirmed with
// that digest, makes it live. The controller owns every rule
// (controller/src/setup/plugin-install.ts); this is the conversation.
//
// Where installs are off (a hosted station, MUSIC_PLUGIN_INSTALL=off) the
// panel says so and shows the CLI and by-hand routes instead.

import { useState } from 'react';
import Link from 'next/link';
import { AdminResponseError, adminJson, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage, notify } from '../../../lib/notify';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Btn } from '../ui';
import type { MusicPluginInstallView, PendingMusicPlugin } from '../../../lib/schemas.generated';
import { MUSIC_PLUGINS_KEY } from './queries';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The server's own words for a refusal, without the route prefix adminJson adds. */
function refusal(err: unknown): string {
  if (err instanceof AdminResponseError && typeof err.body?.error === 'string' && err.body.error) return err.body.error;
  return errorMessage(err);
}

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

export function PluginInstall({ adminFetch, routerUp, onChanged }: { adminFetch: AdminFetch; routerUp: boolean; onChanged: () => Promise<void> }) {
  const q = useAdminQuery<MusicPluginInstallView>({
    key: MUSIC_PLUGINS_KEY,
    adminFetch,
    request: (fetcher, signal) => adminJson<MusicPluginInstallView>(fetcher, '/settings/music-source/plugins', undefined, signal),
  });
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingMusicPlugin | null>(null);
  const [removing, setRemoving] = useState<{ name: string; label: string } | null>(null);

  const view = q.data;
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setProblem(null);
    try {
      await fn();
      await q.refetch();
    } catch (err) {
      setProblem(refusal(err));
    } finally {
      setBusy(null);
    }
  };

  const fetchIt = () => run('fetch', async () => {
    await adminJson(adminFetch, '/settings/music-source/plugins/fetch', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ url }) });
    setUrl('');
  });
  const install = (p: PendingMusicPlugin) => run(`install:${p.name}`, async () => {
    await adminJson(adminFetch, `/settings/music-source/plugins/${p.name}/install`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sha256: p.sha256 }) });
    notify.ok(`${p.label} ${p.version} installed`);
    await onChanged();
  });
  const discard = (p: PendingMusicPlugin) => run(`discard:${p.name}`, async () => {
    await adminJson(adminFetch, `/settings/music-source/plugins/${p.name}/pending`, { method: 'DELETE' });
  });
  const remove = (name: string, label: string) => run(`remove:${name}`, async () => {
    await adminJson(adminFetch, `/settings/music-source/plugins/${name}`, { method: 'DELETE' });
    notify.ok(`${label} removed`);
    await onChanged();
  });

  if (!view) return <div className="text-[12px] text-muted">{q.isError ? refusal(q.error) : 'Loading…'}</div>;

  return (
    <div className="grid gap-3 text-[12px] leading-[1.55] text-ink">
      <p className="m-0">
        Other servers come as <b>source plugins</b>: code that runs in the music router, with the settings of every source
        you have set up within its reach. Install only one you have read and trust.{' '}
        <Link href="/plugins" className="underline">Find a plugin</Link>
        {' · '}
        <Link href="/manual/music-sources" className="underline">Installing and writing one</Link>
      </p>

      {view.enabled ? (
        <div className="grid gap-1.5">
          <Label htmlFor="plugin-install-url">Plugin on GitHub</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="plugin-install-url"
              value={url}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/subwave-source-…"
              onChange={(ev) => setUrl(ev.target.value)}
              onKeyDown={(ev) => { if (ev.key === 'Enter' && url.trim() && !busy && routerUp) void fetchIt(); }}
              className="max-w-[420px] flex-1"
            />
            <Btn sm onClick={() => void fetchIt()} disabled={!url.trim() || !!busy || !routerUp}>
              {busy === 'fetch' ? 'Fetching…' : 'Fetch for review'}
            </Btn>
          </div>
          <div className="font-mono text-[11px] text-muted">
            A public GitHub repository, or a folder in one. Fetching runs nothing: you review it first.
            {routerUp ? '' : ' The music router is not answering, so nothing can be installed right now.'}
          </div>
        </div>
      ) : (
        <div className="border border-[color-mix(in_oklab,var(--ink)_35%,transparent)] bg-[var(--ink-softer)] p-3">
          <p className="m-0">{view.reason}</p>
          <p className="m-0 mt-2 text-muted">
            With the CLI, <code>subwave source add &lt;folder or link&gt;</code> installs one and rescans. By hand, copy a
            plugin folder into <code>state/router/plugins/</code> as root, then Rescan plugins.
          </p>
        </div>
      )}

      {problem && <div role="alert" className="border border-[var(--danger)] bg-[var(--ink-softer)] px-3 py-2 text-[var(--danger)]">{problem}</div>}

      {view.pending.map((p) => (
        <div key={p.name} className="grid gap-2 border border-ink bg-[var(--ink-softer)] p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong className="font-mono text-[12px] tracking-[0.08em] uppercase">{p.label} {p.version}</strong>
            <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
              waiting for review · {p.replaces !== null ? `replaces ${p.replaces || 'the installed copy'}` : 'new plugin'}
            </span>
          </div>
          {p.description && <p className="m-0 text-muted">{p.description}</p>}
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted">From</dt>
            <dd className="m-0 min-w-0 break-all">
              <a href={p.source.url} target="_blank" rel="noopener noreferrer" className="underline">
                {p.source.owner}/{p.source.repo}{p.source.subdir ? `/${p.source.subdir}` : ''}
              </a>
              {p.source.commit
                ? <> at commit <code>{p.source.commit.slice(0, 10)}</code></>
                : <> at <code>{p.source.ref ?? 'the default branch'}</code> (GitHub did not name the commit)</>}
            </dd>
            <dt className="text-muted">Installs as</dt>
            <dd className="m-0"><code>{p.name}</code> · plugin API v{p.apiVersion}</dd>
            <dt className="text-muted">Content</dt>
            <dd className="m-0">
              <details>
                <summary className="cursor-pointer">{p.files.length} file{p.files.length === 1 ? '' : 's'}, {kb(p.bytes)}</summary>
                <ul className="m-0 mt-1 max-h-[180px] list-none overflow-auto p-0 font-mono text-[11px] text-muted">
                  {p.files.map((f) => <li key={f.rel}>{f.rel} <span className="opacity-70">· {kb(f.size)}</span></li>)}
                </ul>
              </details>
            </dd>
            <dt className="text-muted">Digest</dt>
            <dd className="m-0 font-mono text-[11px] break-all" title="SHA-256 over every file's path and bytes">{p.sha256}</dd>
          </dl>
          <p className="m-0 text-muted">
            Nothing here has run. <a href={p.source.url} target="_blank" rel="noopener noreferrer" className="underline">Read the code on GitHub</a>{' '}
            before you install it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Btn sm tone="accent" onClick={() => setConfirm(p)} disabled={!!busy || !routerUp}>
              {busy === `install:${p.name}` ? 'Installing…' : `Install ${p.label}…`}
            </Btn>
            <Btn sm onClick={() => void discard(p)} disabled={!!busy}>{busy === `discard:${p.name}` ? 'Discarding…' : 'Discard'}</Btn>
          </div>
        </div>
      ))}

      {view.installed.length > 0 && (
        <div className="grid gap-1.5">
          <span className="font-mono text-[10px] font-bold tracking-[0.12em] text-muted uppercase">Installed plugins</span>
          {view.installed.map((p) => (
            <div key={p.name} className="flex flex-wrap items-center justify-between gap-2 border-t border-[color-mix(in_oklab,var(--ink)_20%,transparent)] pt-1.5">
              <span className="min-w-0">
                <b>{p.label}</b> <span className="text-muted">{p.version}{p.onAir ? ' · on air' : ''}</span>
                {p.error && <span className="block text-[var(--danger)]">{p.error}</span>}
              </span>
              {view.enabled && (
                <Btn sm onClick={() => setRemoving({ name: p.name, label: p.label })} disabled={!!busy || p.onAir} title={p.onAir ? 'The station is playing from this plugin. Switch to another source first.' : undefined}>
                  {busy === `remove:${p.name}` ? 'Removing…' : 'Remove'}
                </Btn>
              )}
            </div>
          ))}
        </div>
      )}

      {confirm && (
        <V3AlertDialog
          open
          onOpenChange={(open) => { if (!open) setConfirm(null); }}
          title={`Install ${confirm.label} ${confirm.version}?`}
          description={`This plugin's code starts running in the music router, where it can reach the settings of every music source on this station. It ${confirm.replaces !== null ? `replaces the installed ${confirm.replaces || 'copy'}` : 'is added as a new source'}; the station keeps playing from its current source until you switch.`}
          confirmLabel={`Install ${confirm.label}`}
          danger
          onConfirm={() => { const p = confirm; setConfirm(null); void install(p); }}
        />
      )}
      {removing && (
        <V3AlertDialog
          open
          onOpenChange={(open) => { if (!open) setRemoving(null); }}
          title={`Remove ${removing.label}?`}
          description="Its code is deleted from this station. Settings you saved for it stay on file, and so does anything it stored, in case you install it again."
          confirmLabel={`Remove ${removing.label}`}
          danger
          onConfirm={() => { const r = removing; setRemoving(null); void remove(r.name, r.label); }}
        />
      )}
    </div>
  );
}
