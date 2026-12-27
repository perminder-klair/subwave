import { useRef, type HTMLAttributes } from 'react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';

type Props = HTMLAttributes<HTMLElement> & {
  as?: 'span' | 'div' | 'i' | 'strong';
  /** CSS lengths along the timeline. */
  left?: string;
  width?: string;
  color?: string;
};

/** An element the data puts somewhere along a timeline, or gives a song's colour. */
export function Placed({ as: Tag = 'span', left, width, color, ...rest }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useDynamicStyle(ref, { left, width, color });
  return <Tag ref={ref} {...rest} />;
}
