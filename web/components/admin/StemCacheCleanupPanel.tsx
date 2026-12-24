'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { adminJson } from '../../lib/admin-query';
import { errorMessage } from '../../lib/notify';
import { V3AlertDialog } from '../ui/alert-dialog';
import { Btn, Card } from './ui';
import { settingsKeys } from './settings/queries';
import { fmtGb } from './settings/stem-budget';

type Style = 'legacy' | 'new-style';
type Choice = 'all' | 'rarely-played' | 'stale';
type Preview = { id: string; style: Style; choice: Choice; count: number; bytes: number };
type Result = { removed: number; freedBytes: number; error?: string };

export default function StemCacheCleanupPanel({ style }: { style: Style }) {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const queries = useQueryClient();
  const [choice, setChoice] = useState<Choice>('all');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const canRun = hydrated && !needsAuth;
  const entryLabel = style === 'legacy' ? 'track caches' : 'stem windows';

  function post<T>(action: string, body: object) {
    return adminJson<T>(adminFetch, `/stem-cache/cleanup/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={style === 'legacy' ? 'Legacy stem cache cleanup' : 'New Style stem cache cleanup'}>
      <p className="mb-3 text-sm text-muted">
        If you’re sure you won’t use {style === 'legacy' ? 'Legacy' : 'New Style'} Stems again,
        you can free up disk space by deleting its cached stems. Run a dry run to see how much
        space you could recover.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm">
          Cleanup option
          <select
            className="v3-focus w-full min-w-0 border border-input bg-field px-2 py-1.5"
            value={choice}
            onChange={event => {
              setChoice(event.target.value as Choice);
              setPreview(null);
              setResult(null);
              setError('');
            }}
            disabled={busy || !canRun}
          >
            <option value="all">All entries in this style</option>
            <option value="rarely-played">Tracks with no plays in the last 90 days</option>
            {style === 'new-style' && <option value="stale">Stale source or beat grid windows</option>}
          </select>
        </label>
        <Btn disabled={busy || !canRun} onClick={() => void run(async () => {
          setResult(null);
          setPreview(null);
          setPreview(await post<Preview>('preview', { style, choice }));
        })}>Run dry run</Btn>
      </div>
      <div className="mt-3 grid gap-2 text-sm" aria-live="polite">
        {busy && <p>Working on the cache…</p>}
        {error && <p role="alert">{error}</p>}
        {preview && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{preview.count
              ? `${preview.count.toLocaleString('en-GB')} ${entryLabel} · ${fmtGb(preview.bytes)} estimated to free`
              : 'No matching cache entries.'}</p>
            {preview.count > 0 && <Btn tone="danger" disabled={busy || !canRun}
              onClick={() => {
                setAcknowledging(style === 'legacy');
                setDialogOpen(true);
              }}>Review deletion</Btn>}
          </div>
        )}
        {result && <p>{result.removed.toLocaleString('en-GB')} {entryLabel} removed · {fmtGb(result.freedBytes)} freed</p>}
        {result?.error && <p role="alert">{result.error}</p>}
      </div>
      <V3AlertDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={acknowledging ? 'Legacy stem deletion is permanent' : 'Permanently delete cached stems?'}
        description={acknowledging
          ? 'Deleted stems cannot be recovered. Tracks may need to be separated again before Legacy blends can use them.'
          : preview ? `Delete ${preview.count.toLocaleString('en-GB')} ${entryLabel} from this dry run and free an estimated ${fmtGb(preview.bytes)}?` : ''}
        confirmLabel={acknowledging ? 'I understand' : 'Delete cached stems'}
        danger={!acknowledging}
        onConfirm={() => {
          if (!preview || !canRun) return;
          void run(async () => {
            if (acknowledging) {
              await post('acknowledge', { id: preview.id, acknowledgeIrreversible: true });
              setAcknowledging(false);
              setDialogOpen(true);
              return;
            }
            const outcome = await post<Result>('apply', { id: preview.id, confirm: true });
            setResult(outcome);
            setPreview(null);
            void queries.invalidateQueries({ queryKey: settingsKeys.stemUsage() });
          });
        }}
      />
    </Card>
  );
}
