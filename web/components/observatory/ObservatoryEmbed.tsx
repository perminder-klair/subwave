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
// drop frames if it happens under a moving thumb, and more than a slow machine
// should pay for a section its reader never gets to. So nothing is built until
// the map is a couple of screens away; from there it is built in the first still
// moment, and only a reader who never pauses gets it built as they arrive.
const STILL_MS = 350;
const NEAR = '200% 0px';
const ARRIVING = '60% 0px';

export default function ObservatoryEmbed() {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || !box.current) return;
    const build = () => setReady(true);
    let near = false;
    let timer = 0;
    // Counted again from the last scroll, and only while the map is near.
    const waitForStill = () => {
      window.clearTimeout(timer);
      if (near) timer = window.setTimeout(build, STILL_MS);
    };
    const nearing = new IntersectionObserver(
      ([entry]) => {
        near = !!entry?.isIntersecting;
        waitForStill();
      },
      { rootMargin: NEAR },
    );
    const arriving = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) build();
      },
      { rootMargin: ARRIVING },
    );
    nearing.observe(box.current);
    arriving.observe(box.current);
    window.addEventListener('scroll', waitForStill, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', waitForStill);
      nearing.disconnect();
      arriving.disconnect();
    };
  }, [ready]);
  return <div ref={box}>{ready ? <ObservatoryShowcase /> : <Loading />}</div>;
}
