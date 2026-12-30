'use client';

import { useEffect } from 'react';

// Two things the landing page does once it is in the browser. Renders nothing.
//
// It stills whatever is off screen. The page carries some two dozen looping
// animations (the record, the desk, the player's own), and a loop that cannot
// be seen still costs a style pass every frame, which is what made scrolling
// heavy. Each section out of view carries `data-offstage`, and the stylesheet
// pauses what is inside it.
//
// It finishes a jump from another page. A link to /landing#tune-in arrives
// while the route's loading screen is up, so there is nothing to scroll to yet
// and the reader is left at the top.

// Sections wake a little before they arrive, so none is seen starting.
const WAKE_MARGIN = '20% 0px';

export default function PageStage({ rootId }: { rootId: string }) {
  useEffect(() => {
    const sections = document.querySelectorAll(`#${rootId} > section`);
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.target.toggleAttribute('data-offstage', !e.isIntersecting);
      },
      { rootMargin: WAKE_MARGIN },
    );
    for (const s of sections) seen.observe(s);
    return () => seen.disconnect();
  }, [rootId]);

  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const frame = requestAnimationFrame(() => {
      // Already moved: the browser made the jump, or put a reload back in place.
      if (window.scrollY > 4) return;
      document.getElementById(id)?.scrollIntoView({ behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return null;
}
