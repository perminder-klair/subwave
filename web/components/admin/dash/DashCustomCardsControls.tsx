'use client';

import { useState } from 'react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { CartwallSettings } from './CartwallSettings';
import { useDashLayout } from './DashLayoutControls';
import { CUSTOM_CARD_TYPES, type CustomCardKind } from './grid-layout';
import styles from './DashGrid.module.css';

export function DashCustomCardsControls() {
  const { layouts, addCustom, renameCustom, removeCustom } = useDashLayout();
  const [kind, setKind] = useState<CustomCardKind>('artwork');
  const [name, setName] = useState('');
  return <div className={styles.customTools}>
    <form onSubmit={event => {
      event.preventDefault();
      addCustom(kind, name);
      setName('');
    }}>
      <label>Card type
        <select className={styles.field} value={kind} onChange={event => setKind(event.target.value as CustomCardKind)}>
          {(Object.keys(CUSTOM_CARD_TYPES) as CustomCardKind[]).map(key =>
            <option key={key} value={key}>{CUSTOM_CARD_TYPES[key]}</option>)}
        </select>
      </label>
      <label>Card name <Input value={name} maxLength={80} placeholder={CUSTOM_CARD_TYPES[kind]}
        onChange={event => setName(event.target.value)} /></label>
      <Button type="submit">Add card</Button>
    </form>
    {(layouts.customCards ?? []).map(card => <div className={styles.customEntry} key={card.id}>
      <span>{CUSTOM_CARD_TYPES[card.kind]}</span>
      <Input aria-label={`Name for ${card.name}`} defaultValue={card.name} maxLength={80}
        onBlur={event => {
          const next = event.currentTarget.value.trim() || CUSTOM_CARD_TYPES[card.kind];
          event.currentTarget.value = next;
          if (next !== card.name) renameCustom(card.id, next);
        }}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      <Button type="button" size="sm" variant="ghost" onClick={() => removeCustom(card.id)}>Remove</Button>
      {card.kind === 'cartwall' && <CartwallSettings card={card} />}
    </div>)}
  </div>;
}
