// The few actions the site reports to Google Analytics beyond a page view. A
// no-op unless the layout loaded gtag.js, which it does only with a Measurement
// ID (lib/ga.ts), so an install without one reports nothing. Never pass anything
// a person typed, or anything that names them.

export const GA_CLICKS = ['setup_click', 'get_apps_click', 'store_click'] as const;
export type GaClick = (typeof GA_CLICKS)[number];
export type GaEvent = GaClick | 'stream_play';

type Gtag = (command: 'event', name: string, params?: Record<string, string>) => void;

export function gaEvent(name: GaEvent, params?: Record<string, string>): void {
  const gtag = (globalThis as { gtag?: Gtag }).gtag;
  if (typeof gtag === 'function') gtag('event', name, params);
}

/** Marks a link for components/GaClicks.tsx, so a server component can report a
 *  press without becoming a client one. `label` says which link it was. */
export function gaClick(name: GaClick, label: string) {
  return { 'data-ga': name, 'data-ga-label': label };
}

export function isGaClick(name: string | undefined): name is GaClick {
  return (GA_CLICKS as readonly string[]).includes(name ?? '');
}
