'use client';

// Settings → Backup → "Database maintenance": the library database's
// size and what a VACUUM could give back, a VACUUM run on the next controller
// start, and the rollback copies it leaves. The one-click form of
// `npm run db-maintenance` (controller music/db-maintenance-cli.ts; the files,
// the boot hook and the routes in music/db-maintenance-state.ts and
// routes/library/db-maintenance.ts; docs/internals/infrastructure.md,
// "Database maintenance").
//
// GET /library/db-maintenance serves only stored figures: the report is taken
// by "Take a report" (POST …/report, a background scan in the controller, one
// at a time), so the card polls while it runs. "Vacuum and restart now" asks
// once, naming the database's size, then the controller answers 202 and
// restarts; the card polls until it answers again and shows the run's result.
// Each rollback copy has its own delete, asked once with its size.

import { useEffect, useState } from 'react';
import { useAdminAuth } from '../../lib/adminAuth';
import { adminJson, useAdminMutation, useAdminQuery, type AdminFetch } from '../../lib/admin-query';
import { errorMessage, notify } from '../../lib/notify';
import {
  dbMaintenanceStateSchema,
  type DbMaintenancePending,
  type DbMaintenanceReport,
  type DbMaintenanceRollbackCopy,
  type DbMaintenanceRunResult,
  type DbMaintenanceState,
} from '../../lib/schemas.generated';
import { Card, Btn, Pill } from './ui';
import { V3AlertDialog } from '../ui/alert-dialog';

export const DB_MAINTENANCE_CARD_TITLE = 'Database maintenance';

export const dbMaintenanceKeys = {
  all: ['db-maintenance'] as const,
  state: () => [...dbMaintenanceKeys.all, 'state'] as const,
};

export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Free disk short of what a boot run needs: the run would be refused. */
export function diskShort(state: Pick<DbMaintenanceState, 'diskFreeBytes' | 'runNeedsBytes'>): boolean {
  return state.diskFreeBytes != null && state.runNeedsBytes != null && state.diskFreeBytes < state.runNeedsBytes;
}

/** The steps a flagged run takes, in plain words. */
export function pendingSteps(p: Pick<DbMaintenancePending, 'rebuild' | 'backup'>): string {
  return [
    p.backup ? 'a rollback copy' : '',
    p.rebuild ? 'the oversized WITHOUT ROWID tables rebuilt' : '',
    'VACUUM',
    'an integrity check',
  ].filter(Boolean).join(', then ');
}

export function restartDialog(state: Pick<DbMaintenanceState, 'dbBytes' | 'report' | 'runNeedsBytes'>): { title: string; description: string } {
  const size = state.dbBytes != null ? fmtBytes(state.dbBytes) : 'the library database';
  const back = state.report ? ` A VACUUM could give back up to ${fmtBytes(state.report.vacuumEstimateBytes)}.` : '';
  return {
    title: 'Vacuum the library database now?',
    description: `The controller restarts and, before it opens the library, copies ${size} to a rollback copy, then compacts it.${back}`
      + ' The music keeps playing; the DJ is silent and the admin unreachable until it is back, a few minutes on a large library.'
      + ' A running tagging or analysis job stops with the restart.',
  };
}

export function deleteDialog(copy: DbMaintenanceRollbackCopy): { title: string; description: string } {
  return {
    title: 'Delete this rollback copy?',
    description: `${copy.name} (${fmtBytes(copy.bytes)}, ${fmtWhen(copy.modifiedAt)}) is the library as it was before a maintenance run. Delete it once the station runs fine on the result; it cannot be undone.`,
  };
}

/** Back from a "restart now": the flag consumed and a run newer than the one on record before the press. */
export function backFromRestart(state: Pick<DbMaintenanceState, 'pending' | 'lastRun'> | undefined, lastRunStartedAt: string | null): boolean {
  return !!state && !state.pending && !!state.lastRun && state.lastRun.startedAt !== lastRunStartedAt;
}

/** One line on the last boot run. */
export function lastRunLine(run: DbMaintenanceRunResult): { tone: 'ok' | 'failed' | 'refused' | 'interrupted'; text: string } {
  if (run.ok === null) {
    return { tone: 'interrupted', text: `Started ${fmtWhen(run.startedAt)} and never finished (the controller stopped during it). Check the database before relying on it; a rollback copy, if one was written, is listed below.` };
  }
  if (!run.ok) {
    return { tone: run.refused ? 'refused' : 'failed', text: `${run.refused ? 'Refused' : 'Failed'} ${fmtWhen(run.endedAt ?? run.startedAt)}: ${run.error ?? 'no reason recorded'}. The controller started on the database as it was.` };
  }
  const sizes = run.beforeBytes != null && run.afterBytes != null
    ? `${fmtBytes(run.beforeBytes)} → ${fmtBytes(run.afterBytes)} (${fmtBytes(Math.max(0, run.beforeBytes - run.afterBytes))} back)`
    : 'done';
  const rebuilt = run.rebuiltTables.length ? `, rebuilt ${run.rebuiltTables.join(', ')}` : '';
  return { tone: 'ok', text: `Done ${fmtWhen(run.endedAt ?? run.startedAt)}: ${sizes}${rebuilt}, integrity check ${run.integrity ?? 'ok'}.${run.rollbackCopy ? ` Rollback copy ${run.rollbackCopy}.` : ''}` };
}

function ReportView({ report }: { report: DbMaintenanceReport }) {
  const tiles = [
    { n: fmtBytes(report.fileBytes), l: 'on disk', title: `The database file and its WAL sidecar; page size ${report.pageSize} B, ${report.pageCount.toLocaleString('en-GB')} pages, journal ${report.journalMode}.` },
    { n: fmtBytes(report.freelistBytes), l: 'free list', title: 'Whole pages SQLite holds empty inside the file, after deletes. A VACUUM gives them back to the disk.' },
    { n: fmtBytes(report.unusedBytes), l: 'unused in pages', title: 'Bytes left empty inside used pages. A VACUUM repacks the tables and gives most of it back.' },
    { n: fmtBytes(report.vacuumEstimateBytes), l: 'a vacuum could give back', title: 'An upper bound: the free list plus the unused bytes in pages. The real figure is a little lower.', accent: report.vacuumEstimateBytes > 0 },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map(t => (
          <div key={t.l} className={`metric${t.accent ? ' accent' : ''}`} title={t.title} tabIndex={0}>
            <div className="n mono-num">{t.n}</div>
            <div className="l">{t.l}</div>
          </div>
        ))}
      </div>
      <p className="text-sm">
        A vacuum could give back up to <strong className="mono-num">{fmtBytes(report.vacuumEstimateBytes)}</strong>.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <caption className="py-1 text-left text-xs font-semibold tracking-wide uppercase">
            The {report.top.length} biggest of {report.btreeCount} tables and indexes
          </caption>
          <thead>
            <tr className="text-left text-[11px] text-muted">
              <th className="py-1 pr-3 font-normal">name</th>
              <th className="hidden py-1 pr-3 font-normal sm:table-cell">kind</th>
              <th className="py-1 pr-3 text-right font-normal">disk</th>
              <th className="py-1 pr-3 text-right font-normal">unused</th>
              <th className="py-1 text-right font-normal">fill</th>
            </tr>
          </thead>
          <tbody>
            {report.top.map(b => (
              <tr key={b.name} className="border-t border-[var(--separator-soft)]">
                <td className="py-1 pr-3 break-all">{b.name}</td>
                <td className="hidden py-1 pr-3 text-muted sm:table-cell">{b.kind === 'index' ? `index on ${b.table}` : b.withoutRowid ? 'table, without rowid' : 'table'}</td>
                <td className="mono-num py-1 pr-3 text-right whitespace-nowrap">{fmtBytes(b.diskBytes)}</td>
                <td className="mono-num py-1 pr-3 text-right whitespace-nowrap">{fmtBytes(b.unusedBytes)}</td>
                <td className="mono-num py-1 text-right whitespace-nowrap">{b.fillPct == null ? '–' : `${b.fillPct} %`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.flagged.length ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-sm">
          {report.flagged.map(f => (
            <li key={f.table}>
              <Pill tone="accent">rebuild</Pill>{' '}
              <strong>{f.table}</strong> ({fmtBytes(f.diskBytes)}) is too big for WITHOUT ROWID: {f.reason}. A rebuild as a
              rowid table would save about <span className="mono-num">{fmtBytes(f.estimatedSavingBytes)}</span>; the vacuum
              below runs it first.
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">
          No WITHOUT ROWID table needs a rebuild{report.withoutRowidFine.length ? ` (${report.withoutRowidFine.join(', ')}: small rows, fine)` : ''}.
        </p>
      )}
      <p className="text-[12px] text-muted">
        Report taken {fmtWhen(report.takenAt)}, in {(report.durationMs / 1000).toFixed(1)} s.
      </p>
    </div>
  );
}

export interface DbMaintenanceViewProps {
  state: DbMaintenanceState;
  /** The controller was asked to restart and has not answered since. */
  restarting: boolean;
  busy: boolean;
  onFlag: () => void;
  onRestartNow: () => void;
  onCancel: () => void;
  onDelete: (copy: DbMaintenanceRollbackCopy) => void;
}

export function DbMaintenanceView({ state, restarting, busy, onFlag, onRestartNow, onCancel, onDelete }: DbMaintenanceViewProps) {
  const short = diskShort(state);
  const run = state.lastRun ? lastRunLine(state.lastRun) : null;
  const noDb = state.dbBytes == null;
  return (
    <div className="flex flex-col gap-4">
      {state.refreshing ? (
        <p className="text-sm" role="status">Taking the report: it reads every page of the database, a few seconds on a large library…</p>
      ) : !state.report ? (
        <p className="text-sm text-muted">
          No report yet. Taking one reads every page of the database in the background (a few seconds on a large library);
          the station keeps running.
        </p>
      ) : null}
      {state.refreshError && (
        <p className="text-sm" role="alert"><Pill tone="accent">report failed</Pill> {state.refreshError}</p>
      )}
      {state.report && <ReportView report={state.report} />}

      <div className="flex flex-col gap-2">
        <p className="text-xs font-semibold tracking-wide uppercase">Vacuum</p>
        {restarting ? (
          <p className="text-sm" role="status">Restarting the controller to run it; this card comes back when it answers again.</p>
        ) : state.pending ? (
          <p className="text-sm" role="status">
            <Pill tone="accent">flagged</Pill> On the next controller start ({fmtWhen(state.pending.requestedAt)}): {pendingSteps(state.pending)}.
          </p>
        ) : (
          <p className="text-sm text-muted">
            Runs when the controller next starts, before it opens the library: {pendingSteps({ backup: true, rebuild: state.report ? state.report.flagged.length > 0 : true })}.
            Nothing is written while the station runs.
          </p>
        )}
        {state.diskFreeBytes != null && state.runNeedsBytes != null && (
          <p className={`text-sm${short ? '' : ' text-muted'}`}>
            {short && <><Pill tone="accent">not enough disk</Pill>{' '}</>}
            Free disk <span className="mono-num">{fmtBytes(state.diskFreeBytes)}</span>; a run needs{' '}
            <span className="mono-num">{fmtBytes(state.runNeedsBytes)}</span> (the rollback copy and the VACUUM, each the database&rsquo;s size + 10 %).
            {short ? ' The run would be refused: free some disk first.' : ''}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {state.pending ? (
            <>
              <Btn sm disabled={busy || restarting} onClick={onCancel}>Cancel</Btn>
              <Btn sm tone="solid" disabled={busy || restarting} onClick={onRestartNow}>Restart now</Btn>
            </>
          ) : (
            <>
              <Btn sm disabled={busy || restarting || short || noDb} onClick={onFlag} title="Flags the run for the next time the controller starts (a deploy, a restart); nothing happens now.">
                Vacuum on next restart
              </Btn>
              <Btn sm tone="solid" disabled={busy || restarting || short || noDb} onClick={onRestartNow}>
                Vacuum and restart now
              </Btn>
            </>
          )}
        </div>
        {run && (
          <p className="text-sm" role="status">
            <Pill tone={run.tone === 'ok' ? 'ink' : 'accent'}>last run {run.tone}</Pill> {run.text}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs font-semibold tracking-wide uppercase">Rollback copies</p>
        {state.rollbackCopies.length ? (
          state.rollbackCopies.map(c => (
            <div key={c.name} className="grid grid-cols-[1fr_auto_auto] items-center gap-x-3 border-b border-[var(--separator-soft)] py-1.5 last:border-0">
              <span className="min-w-0 text-[13px] break-all">
                {c.name}
                <span className="break-normal whitespace-nowrap text-muted"> · {fmtWhen(c.modifiedAt)}</span>
              </span>
              <span className="mono-num text-[13px]">{fmtBytes(c.bytes)}</span>
              <Btn sm tone="danger" disabled={busy} onClick={() => onDelete(c)}>Delete</Btn>
            </div>
          ))
        ) : (
          <p className="text-sm text-muted">None. Each run writes one beside the database, the size of the database.</p>
        )}
        <p className="text-[12px] text-muted">
          Keep the newest copy until the station has run fine on the result (the library pages load, the DJ picks, the next
          backup succeeds). To roll back: stop the controller, move the copy over <code>library.db</code> (removing any{' '}
          <code>library.db-wal</code>/<code>-shm</code>), start it.
        </p>
      </div>
    </div>
  );
}

type FlagVars = { restartNow: boolean };
type FlagAnswer = { pending: DbMaintenancePending; restarting: boolean };

function useDbMaintenanceMutations(adminFetch: AdminFetch) {
  const json = { 'content-type': 'application/json' };
  const report = useAdminMutation<{ started: boolean }, void>({
    adminFetch,
    request: (_v, fetcher) => adminJson(fetcher, '/library/db-maintenance/report', { method: 'POST' }),
    onDone: (_d, _v, client) => {
      client.setQueryData<DbMaintenanceState>(dbMaintenanceKeys.state(), prev => (prev ? { ...prev, refreshing: true, refreshError: null } : prev));
    },
  });
  const flag = useAdminMutation<FlagAnswer, FlagVars>({
    adminFetch,
    request: (vars, fetcher) => adminJson(fetcher, '/library/db-maintenance/vacuum-on-restart', {
      method: 'POST', headers: json, body: JSON.stringify(vars),
    }),
    onDone: (d, _v, client) => {
      client.setQueryData<DbMaintenanceState>(dbMaintenanceKeys.state(), prev => (prev ? { ...prev, pending: d.pending } : prev));
    },
  });
  const cancel = useAdminMutation<{ pending: null }, void>({
    adminFetch,
    request: (_v, fetcher) => adminJson(fetcher, '/library/db-maintenance/vacuum-on-restart', { method: 'DELETE' }),
    onDone: (_d, _v, client) => {
      client.setQueryData<DbMaintenanceState>(dbMaintenanceKeys.state(), prev => (prev ? { ...prev, pending: null } : prev));
    },
  });
  const remove = useAdminMutation<{ deleted: string; rollbackCopies: DbMaintenanceRollbackCopy[] }, string>({
    adminFetch,
    request: (name, fetcher) => adminJson(fetcher, `/library/db-maintenance/rollback/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    onDone: (d, _v, client) => {
      client.setQueryData<DbMaintenanceState>(dbMaintenanceKeys.state(), prev => (prev ? { ...prev, rollbackCopies: d.rollbackCopies } : prev));
    },
  });
  return { report, flag, cancel, remove };
}

export default function DbMaintenancePanel() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const ready = hydrated && !needsAuth;
  // Set by "restart now" to the last run on record before it (a server
  // stamp, so no clock is compared); cleared once the controller answers with
  // the flag consumed and a newer run on record.
  const [restartingFrom, setRestartingFrom] = useState<{ lastRunStartedAt: string | null } | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [toDelete, setToDelete] = useState<DbMaintenanceRollbackCopy | null>(null);
  const q = useAdminQuery<DbMaintenanceState>({
    key: dbMaintenanceKeys.state(),
    adminFetch,
    enabled: ready,
    toastOnError: !restartingFrom,
    refetchInterval: query => (restartingFrom ? 3_000 : query.state.data?.refreshing ? 2_000 : false),
    request: async (fetcher, signal) => {
      const raw = await adminJson<unknown>(fetcher, '/library/db-maintenance', undefined, signal);
      const r = dbMaintenanceStateSchema.safeParse(raw);
      if (!r.success) throw new Error('The controller sent database figures this page cannot read.');
      return r.data;
    },
  });
  const m = useDbMaintenanceMutations(adminFetch);
  const busy = m.report.isPending || m.flag.isPending || m.cancel.isPending || m.remove.isPending;
  const state = q.data;
  const restarting = restartingFrom != null && !backFromRestart(state, restartingFrom.lastRunStartedAt);
  useEffect(() => {
    if (restartingFrom && !restarting) setRestartingFrom(null);
  }, [restartingFrom, restarting]);

  const restartNow = () => {
    const from = { lastRunStartedAt: state?.lastRun?.startedAt ?? null };
    m.flag.mutate({ restartNow: true }, {
      onSuccess: () => { setRestartingFrom(from); notify.ok('Vacuum flagged; the controller is restarting to run it.'); },
    });
  };
  const dialog = state ? restartDialog(state) : null;

  return (
    <Card
      title={DB_MAINTENANCE_CARD_TITLE}
      sub="The library database: what it takes on disk, what a vacuum could give back, and a vacuum on the next controller start."
      right={(
        <Btn sm disabled={!ready || busy || !!state?.refreshing || restarting} onClick={() => m.report.mutate()}>
          {state?.refreshing ? 'Taking the report…' : state?.report ? 'Refresh the report' : 'Take a report'}
        </Btn>
      )}
    >
      {!ready || q.isLoading ? (
        <p className="text-sm text-muted">Reading the stored figures…</p>
      ) : state ? (
        <DbMaintenanceView
          state={state}
          restarting={restarting}
          busy={busy}
          onFlag={() => m.flag.mutate({ restartNow: false }, { onSuccess: () => notify.ok('Vacuum flagged for the next controller start.') })}
          onRestartNow={() => setConfirmRestart(true)}
          onCancel={() => m.cancel.mutate(undefined, { onSuccess: () => notify.ok('Vacuum cancelled.') })}
          onDelete={setToDelete}
        />
      ) : (
        <p className="text-sm text-muted">{q.error ? errorMessage(q.error) : 'The database figures could not be read.'}</p>
      )}
      <V3AlertDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        title={dialog?.title ?? ''}
        description={dialog?.description ?? ''}
        confirmLabel="vacuum and restart"
        danger
        onConfirm={restartNow}
      />
      <V3AlertDialog
        open={toDelete != null}
        onOpenChange={open => { if (!open) setToDelete(null); }}
        title={toDelete ? deleteDialog(toDelete).title : ''}
        description={toDelete ? deleteDialog(toDelete).description : ''}
        confirmLabel="delete"
        danger
        onConfirm={() => {
          const name = toDelete?.name;
          setToDelete(null);
          if (name) m.remove.mutate(name, { onSuccess: () => notify.ok(`Deleted ${name}.`) });
        }}
      />
    </Card>
  );
}
