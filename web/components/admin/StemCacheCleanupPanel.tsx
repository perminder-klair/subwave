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
  const entryLabel = (n: number) => (style === 'legacy' ? (n === 1 ? 'song' : 'songs') : (n === 1 ? 'stem window' : 'stem windows'));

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
    <Card title={style === 'legacy' ? 'Delete old stems' : 'Delete kept stems'}>
      <p className="mb-3 text-sm text-muted">
        {style === 'legacy'
          ? 'These stems were saved for the older Legacy blends, and nothing uses them now. Check how much space they take, then delete them.'
          : 'These stems were kept for stem mixes, which are off. If you turn the mixes back on, they are split again as they’re needed.'}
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
            <option value="all">All of them</option>
            <option value="rarely-played">Tracks with no plays in the last 90 days</option>
            {style === 'new-style' && <option value="stale">Stale source or beat grid windows</option>}
          </select>
        </label>
        <Btn disabled={busy || !canRun} onClick={() => void run(async () => {
          setResult(null);
          setPreview(null);
          setPreview(await post<Preview>('preview', { style, choice }));
        })}>Check space used</Btn>
      </div>
      <div className="mt-3 grid gap-2 text-sm" aria-live="polite">
        {busy && <p>Working on the cache…</p>}
        {error && <p role="alert">{error}</p>}
        {preview && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{preview.count
              ? `${preview.count.toLocaleString('en-GB')} ${entryLabel(preview.count)} · ${fmtGb(preview.bytes)} estimated to free`
              : 'There are none to delete.'}</p>
            {preview.count > 0 && <Btn tone="danger" disabled={busy || !canRun}
              onClick={() => {
                setAcknowledging(style === 'legacy');
                setDialogOpen(true);
              }}>{style === 'legacy' ? 'Delete old stems' : 'Delete kept stems'}</Btn>}
          </div>
        )}
        {result && <p>{result.removed.toLocaleString('en-GB')} {entryLabel(result.removed)} removed · {fmtGb(result.freedBytes)} freed</p>}
        {result?.error && <p role="alert">{result.error}</p>}
      </div>
      <V3AlertDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={acknowledging ? 'Deleting old stems is permanent' : 'Permanently delete cached stems?'}
        description={acknowledging
          ? 'They can’t be recovered. Stem mixes don’t use them, so nothing on air changes.'
          : preview ? `Delete ${preview.count.toLocaleString('en-GB')} ${entryLabel(preview.count)} and free an estimated ${fmtGb(preview.bytes)}?` : ''}
        confirmLabel={acknowledging ? 'I understand' : style === 'legacy' ? 'Delete old stems' : 'Delete kept stems'}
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
