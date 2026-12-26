'use client';

import { useEffect, useRef, useState } from 'react';
import { AudioLines, Radio } from 'lucide-react';
import { useCoverSrc } from '../../../hooks/useCoverSrc';
import { adminJson, useAdminMutation, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import type { ActiveShow, DjState, NowPlayingTrack } from '../../../lib/types';
import { useJinglesQuery, useSfxQuery } from '../imaging/queries';
import { Button } from '../../ui/button';
import { Card } from '../ui';
import { SegmentButton } from './bits';
import { API_BASE } from '../personas/constants';
import type { CartRef, CustomDashCard as CardDefinition } from './grid-layout';
import { cartKey } from './cartwall';
import styles from './CustomDashCard.module.css';

export function CustomDashCard({ card, track, show, dj, adminFetch, ready }: {
  card: CardDefinition;
  track: NowPlayingTrack | null | undefined;
  show: ActiveShow | null | undefined;
  dj: DjState | null | undefined;
  adminFetch: AdminFetch;
  ready: boolean;
}) {
  if (card.kind === 'artwork') return <Artwork name={card.name} track={track} />;
  if (card.kind === 'persona') return <Persona name={card.name} show={show} dj={dj} />;
  return <Cartwall name={card.name} selected={card.carts} adminFetch={adminFetch} ready={ready} />;
}

function Artwork({ name, track }: { name: string; track: NowPlayingTrack | null | undefined }) {
  const src = useCoverSrc(track?.subsonic_id);
  return <Card title={name} className="flex flex-col" bodyClass="flex min-h-0 flex-1 flex-col gap-2">
    <Picture src={src} alt={track?.album || track?.title || 'Now playing artwork'} empty="No artwork available" />
    <PictureCaption label="Now playing" name={track?.title || 'Nothing on air'} detail={track?.artist} />
  </Card>;
}

function Persona({ name, show, dj }: { name: string; show: ActiveShow | null | undefined; dj: DjState | null | undefined }) {
  const avatar = show?.persona?.avatar ?? (typeof dj?.avatar === 'string' ? dj.avatar : null);
  const djName = show?.persona?.name || (typeof dj?.name === 'string' ? dj.name : null);
  const src = avatar?.startsWith('/persona-avatar/') ? `${API_BASE}${avatar}` : avatar;
  return <Card title={name} className="flex flex-col" bodyClass="flex min-h-0 flex-1 flex-col gap-2">
    <Picture src={src} alt={djName || 'On-air DJ'} empty="No persona avatar available" />
    <PictureCaption label="On-air DJ" name={djName || 'No DJ on air'} detail={show?.name} />
  </Card>;
}

function Picture({ src, alt, empty }: { src: string | null | undefined; alt: string; empty: string }) {
  return <PictureContent key={src ?? ''} src={src} alt={alt} empty={empty} />;
}

function PictureContent({ src, alt, empty }: { src: string | null | undefined; alt: string; empty: string }) {
  const [failed, setFailed] = useState(false);
  return <div data-dash-fill className={styles.picture}>
    {src && !failed ? <>
      <img src={src} alt="" aria-hidden="true" className={styles.backdrop} />
      <span className={styles.shade} aria-hidden="true" />
      <img src={src} alt={alt} data-dash-foreground onError={() => setFailed(true)} className={styles.foreground} />
    </> : <span className={styles.empty}>{empty}</span>}
  </div>;
}

function PictureCaption({ label, name, detail }: { label: string; name: string; detail?: string | null }) {
  return <div className={styles.caption}>
    <span className={styles.label}>{label}</span>
    <span className={styles.name}>{name}</span>
    {detail && <span className={styles.detail}>{detail}</span>}
  </div>;
}

type Cart = CartRef & { label: string };
type JingleStatus = {
  now: number;
  pending: { file: string; queuedAt: number }[];
  latest: { file: string; fedAt: number; estimatedAirAt: number } | null;
};

function Cartwall({ name, selected, adminFetch, ready }: {
  name: string; selected?: CartRef[]; adminFetch: AdminFetch; ready: boolean;
}) {
  const jingles = useJinglesQuery(adminFetch, ready, false);
  const sfx = useSfxQuery(adminFetch, ready, false);
  const [watch, setWatch] = useState<{ file: string; at: number; until: number } | null>(null);
  const status = useAdminQuery<JingleStatus>({
    key: ['imaging', 'jingle-playback'], adminFetch, enabled: ready && !!watch,
    refetchInterval: query => {
      const data = query.state.data;
      if (!watch || Date.now() > watch.until) return false;
      if (data?.latest?.file === watch.file && data.latest.fedAt >= watch.at
        && data.latest.estimatedAirAt <= data.now) return false;
      return 3000;
    }, toastOnError: false,
    request: (fetcher, signal) => adminJson(fetcher, '/jingles/status', undefined, signal),
  });
  const fire = useAdminMutation<{ queuedAt?: number }, Cart>({
    adminFetch,
    request: (cart, fetcher) => adminJson(fetcher, `/${cart.kind}/${encodeURIComponent(cart.file)}/play`, { method: 'POST' }),
    onDone: (result, cart) => {
      if (cart.kind === 'jingles') setWatch({ file: cart.file, at: result.queuedAt ?? Date.now(), until: Date.now() + 120_000 });
      void status.refetch();
    },
    toastOnError: false,
  });
  const [cooldown, setCooldown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locked = useRef(false);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const trigger = (cart: Cart) => {
    if (locked.current || fire.isPending) return;
    locked.current = true;
    setCooldown(true);
    timer.current = setTimeout(() => { locked.current = false; setCooldown(false); }, 900);
    fire.mutate(cart);
  };
  const all: Cart[] = [
    ...(jingles.data?.jingles ?? []).map(j => ({ kind: 'jingles' as const, file: j.filename, label: j.text || j.filename })),
    ...(sfx.data?.sfx ?? []).map(s => ({ kind: 'sfx' as const, file: s.name, label: s.name })),
  ];
  const byKey = new Map(all.map(cart => [cartKey(cart), cart]));
  const carts = selected === undefined ? all : selected.flatMap(ref => {
    const cart = byKey.get(cartKey(ref));
    return cart ? [cart] : [];
  });
  const pending = (cart: Cart) => cart.kind === 'jingles' && (
    status.data?.pending.some(item => item.file === cart.file)
    || (status.data?.latest?.file === cart.file && status.data.latest.estimatedAirAt > status.data.now)
  );
  const last = fire.variables;
  const latest = status.data?.latest;
  const confirmed = !!last && last.kind === 'jingles' && !!fire.data?.queuedAt
    && latest?.file === last.file && latest.fedAt >= fire.data.queuedAt;
  const feedback = fire.isError ? fire.error.message : fire.isPending ? 'Sending to mixer…'
    : fire.isSuccess && last ? last.kind === 'sfx' ? `${last.label} sent to mixer · playback unconfirmed`
      : confirmed ? latest!.estimatedAirAt <= (status.data?.now ?? 0) ? `${last.label} · aired (estimated)` : `${last.label} · starting soon`
        : `${last.label} · queued, awaiting mixer confirmation` : '';
  const groups = selected === undefined
    ? [{ label: 'Jingles', carts: carts.filter(cart => cart.kind === 'jingles') },
      { label: 'Sound effects', carts: carts.filter(cart => cart.kind === 'sfx') }]
    : [{ label: 'Selected carts', carts }];
  return <Card title={name} sub="Manual on-air playback" right={
    <Button type="button" size="sm" variant="ghost" disabled={!ready || jingles.isFetching || sfx.isFetching}
      onClick={() => { void jingles.refetch(); void sfx.refetch(); }}>Refresh carts</Button>
  } className="flex flex-col" bodyClass="grid min-h-0 flex-1 content-start gap-3">
    {groups.map(({ label, carts: group }) => {
      const error = label === 'Jingles' ? jingles.error : label === 'Sound effects' ? sfx.error
        : jingles.error || sfx.error;
      return <div key={label} className="grid gap-1.5">
        <h3 className="text-xs font-bold">{label}</h3>
        {error ? <p role="status" className="text-xs text-muted">Could not load {label.toLowerCase()}.</p>
          : !group.length ? <p className="text-xs text-muted">No {label.toLowerCase()} selected.</p>
            : <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
              {group.map(cart => <SegmentButton key={cartKey(cart)} label={cart.label}
                icon={cart.kind === 'jingles' ? Radio : AudioLines}
                busyHere={(fire.isPending && !!last && cartKey(last) === cartKey(cart)) || !!pending(cart)}
                anyBusy={fire.isPending || cooldown || !!pending(cart) || !ready}
                busyLabel={pending(cart) ? 'queued' : 'sending'} title={`Fire ${cart.label}`}
                onFire={() => trigger(cart)} />)}
            </div>}
      </div>;
    })}
    <p role="status" aria-live="polite" className="text-xs text-muted">{feedback}</p>
  </Card>;
}
