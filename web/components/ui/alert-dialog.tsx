'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { cn } from '../../lib/cn';
import { useGlassOn } from '../../hooks/useGlassOn';
import { GlassSlideToConfirm } from '../liquid-glass/glass-slide-to-confirm';

/* V3 AlertDialog — sharp, ink-bordered confirmation modal. The dialog closes
   itself whether or not `onConfirm` fires, and fires at most one action per
   opening (`actionLatch`).

   Enter/exit are CSS animations keyed on Radix's `data-state`, not motion:
   `AlertDialog.Content` doesn't compose with motion/asChild, and Radix's
   Presence already waits for the close animation before unmounting. Centering
   stays on the Tailwind `-translate-*` utilities (the CSS `translate` property
   in v4) so the keyframe's `transform: scale()` composes with it and the box
   zooms from its own centre.

   `slideToConfirm` is for a confirm that takes the station off air (restart the
   mixer, stop the stream, switch the live station): the confirm button becomes
   a Liquid Glass slide-to-confirm, a deliberate drag a stray click or a held
   Enter can't make. It runs through the same latch and closes the dialog the
   way the button does. Where glass may not draw (lite mode, no WebGL2:
   hooks/useGlassOn.ts) it is the plain button, unchanged. */
export interface V3AlertDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  /** Block content under the description (lists, notices). Kept out of
   *  `description`, which renders as a paragraph. */
  details?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm?: () => void;
  /** Optional second action between cancel and confirm, for a choice that is
   *  not a cancel (e.g. "block, let it finish" beside "block + skip now").
   *  Closes the dialog like confirm. Absent, the footer is unchanged. */
  altLabel?: string;
  onAlt?: () => void;
  /** Confirm by sliding a glass thumb rather than a click; see the header. */
  slideToConfirm?: boolean;
}

export function V3AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  details,
  confirmLabel = 'confirm',
  cancelLabel = 'cancel',
  danger = false,
  onConfirm,
  altLabel,
  onAlt,
  slideToConfirm = false,
}: V3AlertDialogProps) {
  const [latch] = useState(actionLatch);
  const opener = useRef<HTMLElement | null>(null);
  const glass = useGlassOn();
  const slide = slideToConfirm && glass;
  useEffect(() => { if (open) latch.arm(); }, [open, latch]);
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="v3-alert-overlay screen-edges fixed inset-0 z-[60] bg-overlay [backdrop-filter:blur(6px)_saturate(1.05)] [-webkit-backdrop-filter:blur(6px)_saturate(1.05)]" />
        <AlertDialog.Content
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={event => {
            // Controlled dialogs have no Radix Trigger to restore focus to.
            // Keep an intentional destination chosen by the caller (e.g. after deletion).
            event.preventDefault();
            if (document.activeElement === document.body || document.activeElement?.closest('[role="alertdialog"]')) {
              if (opener.current?.isConnected) opener.current.focus();
            }
          }}
          className={cn(
            'v3-alert-content fixed top-1/2 left-1/2 z-[70] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 border border-ink bg-bg text-ink shadow-drawer outline-none',
          )}
        >
          <div className="border-b border-ink bg-bar px-5 py-3">
            <AlertDialog.Title className="v3-eyebrow m-0 text-[11px]">
              {title}
            </AlertDialog.Title>
          </div>
          <div className="px-5 py-4">
            <AlertDialog.Description className="m-0 text-[13px] leading-[1.6] text-ink">
              {description}
            </AlertDialog.Description>
            {details}
          </div>
          <div className={cn('flex justify-end gap-2 border-t border-ink bg-bar px-5 py-3 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 [@media(pointer:coarse)]:[&_button]:min-h-11 [@media(pointer:coarse)]:[&_button]:min-w-11', slide && 'flex-wrap items-center')}>
            <AlertDialog.Cancel className="v3-eyebrow v3-focus cursor-pointer border border-ink bg-transparent px-3.5 py-1.5 text-[10px] text-ink">
              {cancelLabel}
            </AlertDialog.Cancel>
            {altLabel && (
              <AlertDialog.Action
                onClick={latch.once(onAlt)}
                className="v3-eyebrow v3-focus cursor-pointer border border-ink bg-transparent px-3.5 py-1.5 text-[10px] text-ink"
              >
                {altLabel}
              </AlertDialog.Action>
            )}
            {slide ? (
              // Full width, first: a track needs room to drag, and the cancel
              // sits under it on the right.
              <GlassSlideToConfirm
                size="sm"
                className="order-first w-full"
                fillClassName={cn('text-white', danger ? 'bg-[#c5302a]' : 'bg-vermilion')}
                onConfirm={() => {
                  latch.once(onConfirm)();
                  onOpenChange(false);
                }}
              >
                {`Slide to ${confirmLabel}`}
              </GlassSlideToConfirm>
            ) : (
              <AlertDialog.Action
                onClick={latch.once(onConfirm)}
                className={cn(
                  'v3-eyebrow v3-focus cursor-pointer border-0 px-3.5 py-1.5 text-[10px] text-white',
                  danger ? 'bg-[#c5302a]' : 'bg-vermilion',
                )}
              >
                {confirmLabel}
              </AlertDialog.Action>
            )}
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/**
 * Lets one action through until re-armed. Radix keeps a closing dialog's
 * content mounted, buttons live, for the 140ms exit animation, so a
 * double-click on confirm ran its action twice: a second never-play that 409ed
 * on the block and skipped anyway, a second skip (#2018). One latch for both
 * actions, re-armed on every open.
 */
export function actionLatch() {
  let spent = false;
  return {
    arm: () => { spent = false; },
    once: (action?: () => void) => () => {
      if (spent) return;
      spent = true;
      action?.();
    },
  };
}
