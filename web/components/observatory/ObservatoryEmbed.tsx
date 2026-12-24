'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';

const Loading = () => (
  <div className="obs-embed-box grid place-items-center">
    <span className="bs-eyebrow text-muted">mapping the library…</span>
  </div>
);

// Client boundary so the constellation (requestAnimationFrame, window, pointer
// gestures) can be loaded with ssr:false from the otherwise-server DJ section.
const ObservatoryShowcase = dynamic(() => import('./ObservatoryShowcase'), {
  ssr: false,
  loading: Loading,
});

// three.js and its first frame are the heaviest thing on the page: long enough to
// drop frames if it happens under a moving thumb. So the map is built in the
// first still moment, once the page has settled and nothing has scrolled for a
// beat, and only a reader who never pauses gets it built as they arrive.
const SETTLE_MS = 1500;
const STILL_MS = 350;
const ARRIVING = '60% 0px';

export default function ObservatoryEmbed() {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || !box.current) return;
    const build = () => setReady(true);
    let timer = window.setTimeout(build, SETTLE_MS);
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(build, STILL_MS);
    };
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) build();
      },
      { rootMargin: ARRIVING },
    );
    seen.observe(box.current);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      seen.disconnect();
    };
  }, [ready]);
  return <div ref={box}>{ready ? <ObservatoryShowcase /> : <Loading />}</div>;
}
