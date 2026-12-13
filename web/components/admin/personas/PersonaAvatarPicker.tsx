'use client';
import { useRef, useState } from 'react';
import type { Persona } from './types';
import { API_BASE, WINKFOLD_PACKS, type WinkfoldPack } from './constants';
import { initialsFor, winkfoldSeed } from './helpers';
import { Btn } from '../ui';
import { Label } from '../../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';

interface PersonaAvatarPickerProps {
  persona: Persona;
  tick: number;
  uploading: boolean;
  onPick: (file: File) => void;
  onGenerate: (pack: WinkfoldPack, seed: string) => void;
  onClear: () => void;
}

export function PersonaAvatarPicker({ persona, tick, uploading, onPick, onGenerate, onClear }: PersonaAvatarPickerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [pack, setPack] = useState<WinkfoldPack>('all');
  // Presses so far: the first draws the name's own face, each later one another.
  const [roll, setRoll] = useState(0);
  const generate = () => {
    onGenerate(pack, winkfoldSeed(persona, roll));
    setRoll(r => r + 1);
  };
  // The public endpoint serves a 1×1 transparent placeholder when no avatar is set,
  // so the admin UI falls back to initials. The ?v=… buster forces a refetch after
  // upload.
  const hasAvatar = !!persona.avatar;
  const src = hasAvatar
    ? `${API_BASE}/persona-avatar/${encodeURIComponent(persona.id)}?v=${tick}`
    : null;
  return (
    <div className="grid gap-2">
      <Label>Avatar</Label>
      <div
        className="relative grid h-[96px] w-[96px] place-items-center overflow-hidden border border-ink bg-[var(--ink-softer)]"
        aria-label={hasAvatar ? `${persona.name} avatar` : 'No avatar set'}
      >
        <span className="text-[22px] font-extrabold tracking-[-0.02em] text-muted">
          {initialsFor(persona.name)}
        </span>
        {src && (
          <img
            src={src}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            onError={e => { e.currentTarget.style.visibility = 'hidden'; }}
          />
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="Upload avatar image"
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) onPick(file);
          // Reset so picking the same file twice still fires onChange.
          e.target.value = '';
        }}
      />
      <div className="grid w-[96px] gap-1.5">
        <Btn sm className="w-full justify-center" onClick={() => inputRef.current?.click()} disabled={uploading}>
          {uploading ? '…' : hasAvatar ? 'Replace' : 'Upload'}
        </Btn>
        <Btn sm className="w-full justify-center" onClick={generate} disabled={uploading} title="Draw a Winkfold avatar from the name. Click again for a different one">
          Generate
        </Btn>
        <Select value={pack} onValueChange={v => setPack(v as WinkfoldPack)} disabled={uploading}>
          <SelectTrigger aria-label="Avatar style for Generate" className="h-7 w-full px-2 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WINKFOLD_PACKS.map(p => (
              <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hasAvatar && (
          <Btn sm tone="danger" className="w-full justify-center" onClick={onClear} disabled={uploading}>
            Remove
          </Btn>
        )}
      </div>
    </div>
  );
}
