'use client';

// A − or + that keeps stepping while it's held (UI SDK's bindRepeat: a finger
// that starts a scroll on it doesn't step, and Space and Enter repeat too).

import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ButtonHTMLAttributes, RefCallback } from 'react';
import { bindRepeat } from '@ui-sdk/core';
import { cn } from '@/lib/cn';

export function RepeatButton({
  onStep,
  buttonRef,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type'> & {
  onStep: () => void;
  buttonRef?: RefCallback<HTMLElement>;
}) {
  const step = useRef(onStep);
  useLayoutEffect(() => { step.current = onStep; });
  const ref = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    const unbind = bindRepeat(el, { onStep: () => step.current() });
    const detach = buttonRef?.(el);
    return () => {
      unbind();
      if (typeof detach === 'function') detach();
      else buttonRef?.(null);
    };
  }, [buttonRef]);
  return <button type="button" ref={ref} className={cn('touch-manipulation select-none', className)} {...rest} />;
}
