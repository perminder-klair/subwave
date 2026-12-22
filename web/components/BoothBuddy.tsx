'use client';

import { memo } from 'react';
import Figure from './booth-buddy/Figure';
import { restPose } from './booth-buddy/motion';
import type { BuddyMood } from './booth-buddy/looks';

// DJ Doc standing still: one pose, no listeners, for a line of text on the
// player. The one that watches the pointer and can be spun is
// booth-buddy/LiveBuddy.tsx; both draw the same figure.

export type { BuddyMood };

export interface BoothBuddyProps {
  mood?: BuddyMood;
  /** The head's width in px, front on; the whole sprite scales from it. */
  size?: number;
  /** Degrees it faces: positive is the viewer's right. */
  facing?: number;
  className?: string;
}

export default memo(function BoothBuddy({ mood = 'content', size = 20, facing = 24, className }: BoothBuddyProps) {
  return <Figure mood={mood} pose={restPose(mood, { yaw: facing, pitch: 0 })} size={size} className={className} />;
});
