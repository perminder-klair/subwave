'use client';

// Connect › Access (S6, getsubwave/subwave-pro#80): pair an operator app with a
// one-time code instead of giving it the admin password, see the devices that
// hold a token, and revoke one.
//
// The code is the station's (POST /tokens/pair): six digits, once, for five
// minutes, for the scopes chosen here. Making another replaces it. The device
// types it in and names itself; its name then shows in the admin booth log
// beside what it sends to air. Making and revoking tokens takes the admin
// password, so this tab is the only place either happens.

import { useEffect, useState } from 'react';
import { TOKEN_SCOPES } from '@/lib/schemas.generated';
import { adminJson, useAdminMutation, useAdminQuery } from '@/lib/admin-query';
import { useAdminAuth } from '@/lib/adminAuth';
import { notify } from '@/lib/notify';
import { SkeletonRows } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { V3AlertDialog } from '@/components/ui/alert-dialog';
import { Btn, Card, Eyebrow, Pill } from '../ui';

type Scope = (typeof TOKEN_SCOPES)[number];

interface TokenView {
  id: string;
  name: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
}

interface AccessRead {
  tokens: TokenView[];
  pairCode: { scopes: Scope[]; expiresAt: string; triesLeft: number } | null;
}

export const accessKeys = {
  all: ['access'] as const,
  tokens: () => ['access', 'tokens'] as const,
};

/** What each scope lets a device do, in the operator's words. */
const SCOPE_WORDS: Record<Scope, string> = {
  read: 'See the queue, the library and what is on air',
  air: 'Queue, say, drops, jingles, skip, fade, the mode',
  shows: 'Take over a show, edit the schedule',
  stream: 'Restart the mixer, stop and start the streams',
  mic: 'Go on air with a live mic (when the station has it)',
  admin: 'Everything else: settings, library, skills',
};

const DEFAULT_SCOPES: Scope[] = ['read', 'air'];

function when(iso: string | null): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

export default function AccessTab() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const read = useAdminQuery<AccessRead>({
    key: accessKeys.tokens(),
    adminFetch,
    enabled: hydrated && !needsAuth,
    request: (fetcher, signal) => adminJson<AccessRead>(fetcher, '/tokens', undefined, signal),
    // The code's status and last-used times move without this tab doing anything.
    refetchInterval: 5_000,
  });
  const [scopes, setScopes] = useState<Scope[]>(DEFAULT_SCOPES);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [revoking, setRevoking] = useState<TokenView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [code]);

  const makeCode = useAdminMutation<{ code: string; expiresAt: string }, Scope[]>({
    adminFetch,
    request: (vars, fetcher) => adminJson(fetcher, '/tokens/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scopes: vars }) }),
    onDone: async (made, _vars, client) => {
      setCode(made);
      setNow(Date.now());
      await client.invalidateQueries({ queryKey: accessKeys.tokens() });
    },
  });
  const cancelCode = useAdminMutation<unknown, void>({
    adminFetch,
    request: (_vars, fetcher) => adminJson(fetcher, '/tokens/pair', { method: 'DELETE' }),
    onDone: async (_d, _v, client) => {
      setCode(null);
      await client.invalidateQueries({ queryKey: accessKeys.tokens() });
    },
  });
  const revoke = useAdminMutation<unknown, TokenView>({
    adminFetch,
    request: (token, fetcher) => adminJson(fetcher, `/tokens/${encodeURIComponent(token.id)}`, { method: 'DELETE' }),
    onDone: async (_d, token, client) => {
      notify.ok(`${token.name} can no longer reach the station`);
      await client.invalidateQueries({ queryKey: accessKeys.tokens() });
    },
  });

  // The code is shown only while the station still holds it.
  const live = read.data?.pairCode;
  const shown = code && live && Date.parse(code.expiresAt) > now ? code : null;
  const left = shown ? Math.max(0, Math.round((Date.parse(shown.expiresAt) - now) / 1000)) : 0;
  const toggle = (s: Scope) => setScopes(prev => (prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]));

  return (
    <div className="grid gap-4">
      <Card title="Pair a device" sub="An operator app gets its own token, never the admin password">
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Eyebrow>What it may do</Eyebrow>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Scopes for the new device">
              {TOKEN_SCOPES.map(s => (
                <Pill key={s} pressed={scopes.includes(s)} tone={scopes.includes(s) ? 'solid' : 'default'} onClick={() => toggle(s)} title={SCOPE_WORDS[s]}>
                  {s}
                </Pill>
              ))}
            </div>
            <ul className="grid gap-0.5 text-[11px] leading-[1.6] text-muted">
              {scopes.map(s => <li key={s}><b className="text-ink">{s}</b>: {SCOPE_WORDS[s]}</li>)}
            </ul>
          </div>
          {shown ? (
            <div className="grid gap-2" aria-live="polite">
              <Eyebrow>Type this code on the device</Eyebrow>
              <div className="font-mono text-[40px] font-extrabold tracking-[0.3em]" aria-label={`Pairing code ${shown.code.split('').join(' ')}`}>{shown.code}</div>
              <div className="text-[11px] text-muted">
                {`Works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more`}
                {live && live.triesLeft < 5 ? `, ${live.triesLeft} wrong tries left` : ''}. Making another replaces it.
              </div>
              <div className="flex gap-2">
                <Btn sm onClick={() => cancelCode.mutate()} disabled={cancelCode.isPending}>Withdraw the code</Btn>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Btn tone="accent" onClick={() => makeCode.mutate(scopes)} disabled={!scopes.length || makeCode.isPending}>Make a pairing code</Btn>
              <span className="text-[11px] text-muted">The app asks for it when you sign in on the device.</span>
            </div>
          )}
        </div>
      </Card>

      <Card title="Paired devices" sub="Each token is one device. Revoking it signs that device out at once.">
        {read.isPending ? (
          <SkeletonRows rows={3} />
        ) : read.isError ? (
          <ErrorState title="Couldn't read the tokens" onRetry={() => void read.refetch()} />
        ) : !read.data.tokens.length ? (
          <EmptyState title="No devices paired" description="Make a pairing code above to pair the first one." />
        ) : (
          <ul className="grid">
            {read.data.tokens.map(t => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{t.name}</div>
                  <div className="text-[11px] text-muted">{`Paired ${when(t.createdAt)} · last used ${when(t.lastUsedAt)}`}</div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {t.scopes.map(s => <Pill key={s} tone="ink">{s}</Pill>)}
                </div>
                <Btn sm tone="danger" onClick={() => setRevoking(t)} disabled={revoke.isPending} aria-label={`Revoke ${t.name}`}>Revoke</Btn>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <V3AlertDialog
        open={!!revoking}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={revoking ? `Revoke ${revoking.name}?` : ''}
        description="It is signed out at once and can't reach the station again until it is paired anew."
        confirmLabel="Revoke"
        danger
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
    </div>
  );
}
