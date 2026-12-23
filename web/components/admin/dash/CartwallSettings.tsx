'use client';

import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Checkbox } from '../../ui/checkbox';
import { useAdminAuth } from '../../../lib/adminAuth';
import { useJinglesQuery, useSfxQuery } from '../imaging/queries';
import { useDashLayout } from './DashLayoutControls';
import { cartKey, moveCart } from './cartwall';
import type { CartRef, CustomDashCard } from './grid-layout';

export function CartwallSettings({ card }: { card: CustomDashCard }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Choose and order carts</summary>
    {open && <CartChoices card={card} />}
  </details>;
}

function CartChoices({ card }: { card: CustomDashCard }) {
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const { setCarts } = useDashLayout();
  const [search, setSearch] = useState('');
  const enabled = hydrated && !needsAuth;
  const jingles = useJinglesQuery(adminFetch, enabled, false);
  const sfx = useSfxQuery(adminFetch, enabled, false);
  const available = [
    ...(jingles.data?.jingles ?? []).map(j => ({ kind: 'jingles' as const, file: j.filename, label: j.text || j.filename })),
    ...(sfx.data?.sfx ?? []).map(s => ({ kind: 'sfx' as const, file: s.name, label: s.name })),
  ];
  const selected = card.carts;
  const update = (carts: CartRef[] | undefined) => setCarts(card.id, carts);
  const labels = new Map(available.map(cart => [cartKey(cart), cart.label]));
  return <div>
    <label><Checkbox checked={selected === undefined}
      onCheckedChange={checked => update(checked === true ? undefined : [])} /> Include all carts</label>
    {selected !== undefined && <>
      <p>Selected carts, in display order</p>
      {selected.map((cart, index) => <div key={cartKey(cart)}>
        <span>{labels.get(cartKey(cart)) ?? cart.file} · {cart.kind}</span>{' '}
        <Button type="button" size="icon-sm" variant="ghost" disabled={index === 0} aria-label={`Move ${labels.get(cartKey(cart)) ?? cart.file} up`} onClick={() => update(moveCart(selected, index, -1))}><ArrowUp aria-hidden /></Button>{' '}
        <Button type="button" size="icon-sm" variant="ghost" disabled={index === selected.length - 1} aria-label={`Move ${labels.get(cartKey(cart)) ?? cart.file} down`} onClick={() => update(moveCart(selected, index, 1))}><ArrowDown aria-hidden /></Button>{' '}
        <Button type="button" size="sm" variant="ghost" onClick={() => update(selected.filter((_, i) => i !== index))}>Remove</Button>
      </div>)}
      <label>Find carts <Input value={search} onChange={event => setSearch(event.target.value)} /></label>
      {(jingles.error || sfx.error) && <p role="status">Some carts could not be loaded.</p>}
      {available.filter(cart => `${cart.label} ${cart.file}`.toLowerCase().includes(search.toLowerCase())).map(cart =>
        <label key={cartKey(cart)}>
          <Checkbox checked={selected.some(item => cartKey(item) === cartKey(cart))}
            onCheckedChange={checked => update(checked === true ? [...selected, { kind: cart.kind, file: cart.file }]
              : selected.filter(item => cartKey(item) !== cartKey(cart)))} />
          {cart.label} · {cart.kind}
        </label>)}
    </>}
  </div>;
}
