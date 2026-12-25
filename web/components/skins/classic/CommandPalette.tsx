'use client';

import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';

export type PlayerDrawer = 'timeline' | 'booth' | 'request' | 'schedule';

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  container: HTMLElement | null;
  tunedIn: boolean;
  muted: boolean;
  onTune: () => void;
  onOpenDrawer: (kind: PlayerDrawer) => void;
  onToggleMute: () => void;
  onShowShortcuts: () => void;
  /** Whether the station offers lyrics at all. */
  lyrics?: boolean;
  /** This listener's choice to show them (AmbientLyrics). */
  lyricsShown?: boolean;
  onToggleLyrics?: () => void;
  /** Focus mode (RecordStage) is on. */
  focus: boolean;
  onToggleFocus: () => void;
}

interface PaletteItem {
  label: string;
  hint: string;
  onSelect: () => void;
}

/* Scope is player actions only — never admin/site routes. */
export default function CommandPalette({
  open,
  onOpenChange,
  container,
  tunedIn,
  muted,
  onTune,
  onOpenDrawer,
  onToggleMute,
  onShowShortcuts,
  lyrics = false,
  lyricsShown = true,
  onToggleLyrics,
  focus,
  onToggleFocus,
}: CommandPaletteProps) {
  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };

  const items: PaletteItem[] = [
    { label: tunedIn ? 'Tune out' : 'Tune in', hint: 'Space', onSelect: run(onTune) },
    { label: 'Open Timeline', hint: '1', onSelect: run(() => onOpenDrawer('timeline')) },
    { label: 'Open Booth feed', hint: '2', onSelect: run(() => onOpenDrawer('booth')) },
    { label: 'Make a request', hint: '3', onSelect: run(() => onOpenDrawer('request')) },
    { label: 'Open Schedule', hint: '4', onSelect: run(() => onOpenDrawer('schedule')) },
    ...(lyrics && onToggleLyrics
      ? [{ label: lyricsShown ? 'Hide lyrics' : 'Show lyrics', hint: 'L', onSelect: run(onToggleLyrics) }]
      : []),
    { label: focus ? 'Leave focus mode' : 'Focus mode', hint: 'F', onSelect: run(onToggleFocus) },
    { label: muted ? 'Unmute' : 'Mute', hint: 'M', onSelect: run(onToggleMute) },
    { label: 'Keyboard shortcuts', hint: '?', onSelect: run(onShowShortcuts) },
  ];

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      container={container}
      label="Command palette"
    >
      <CommandInput placeholder="Type a command…" />
      <CommandList>
        <CommandEmpty>No commands found.</CommandEmpty>
        <CommandGroup heading="Player">
          {items.map((it) => (
            <CommandItem key={it.label} value={it.label} onSelect={it.onSelect}>
              <span>{it.label}</span>
              <Kbd>{it.hint}</Kbd>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
