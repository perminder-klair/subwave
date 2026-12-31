import Link from 'next/link';
import { cn } from '@/lib/cn';
import styles from './landing.module.css';

// The SUB/WAVE nameplate. At rest an off-register plate sits behind it; on
// hover the plate pulls into register and the slash turns into a spinning
// record. `hero` is the landing page's full-width mark, `small` the header's,
// `foot` the footer's.
export default function Wordmark({
  size,
  className,
}: {
  size: 'hero' | 'small' | 'foot';
  className?: string;
}) {
  return (
    <Link
      href="/"
      aria-label="SUB/WAVE home"
      className={cn(
        styles.wm,
        size === 'hero' && styles.wmHero,
        size === 'small' && styles.wmSmall,
        size === 'foot' && styles.wmFoot,
        className,
      )}
    >
      SUB
      <span className={styles.wmSlash}>
        <span className={styles.wmGlyph}>/</span>
        <span className={styles.wmDisc} aria-hidden="true">
          <span className={styles.disc} />
        </span>
      </span>
      WAVE
    </Link>
  );
}
