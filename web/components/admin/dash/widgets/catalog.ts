// The widgets the Dash has. What draws each one is registry.tsx, and where they
// go is dash/layout.ts.
//
// Stations have the ids written down in their saved layouts, so never rename or
// reuse one.

import type { WidgetSpec } from '../layout';

/** One widget: what it is called, where a link finds it, and the widths it
 *  works at. */
export interface DashWidget extends WidgetSpec {
  title: string;
  /** One line for the Add menu. */
  about: string;
  /** Its card's `data-card` slug, which `/admin/dash#slug` links name. */
  anchor: string;
}

const ANY = ['small', 'medium', 'large', 'full'] as const;

// A new widget is added from the gallery, never put on a page by an update:
// DEFAULT_LAYOUT says what a station that changed nothing sees.
export const DASH_WIDGETS = [
  { id: 'mixing-desk', title: 'Mixing Desk', about: 'The song on air, and the queue', anchor: 'mixing-desk', sizes: ['full'], size: 'full' },
  { id: 'talk-desk', title: 'Manual voice DJ', about: 'Send a line to air', anchor: 'manual-voice-dj', sizes: ANY, size: 'large' },
  { id: 'booth-log', title: 'Booth log', about: 'What the DJ said, played and thought', anchor: 'booth-log', sizes: ANY, size: 'medium' },
  { id: 'segments', title: 'DJ segments', about: 'Fire a segment or a skill', anchor: 'dj-segments', sizes: ANY, size: 'full' },
  { id: 'steer', title: 'Steer', about: 'Lean the music and the talk for a while', anchor: 'steer', sizes: ANY, size: 'large' },
  { id: 'takeover', title: 'Takeover', about: 'Jump a show to the front', anchor: 'takeover', sizes: ANY, size: 'medium' },
  { id: 'broadcast', title: 'Broadcast', about: 'Who runs the station', anchor: 'broadcast', sizes: ANY, size: 'large' },
  { id: 'listeners', title: 'Listeners', about: 'Who is tuned in now', anchor: 'listeners', sizes: ANY, size: 'medium' },
  { id: 'requests', title: 'Requests', about: 'What listeners asked, and how it went', anchor: 'requests', sizes: ANY, size: 'full' },
  { id: 'doctor', title: 'Doctor', about: 'What the last health check found', anchor: 'doctor', sizes: ANY, size: 'medium' },
  { id: 'library-coverage', title: 'Library', about: 'How much is tagged, ready and airing', anchor: 'library', sizes: ANY, size: 'medium' },
  { id: 'schedule-today', title: 'Today', about: 'What is on, and what follows', anchor: 'today', sizes: ANY, size: 'medium' },
  { id: 'skyline', title: 'Skyline', about: 'A town with a lit window for every listener', anchor: 'skyline', sizes: ANY, size: 'full' },
  { id: 'apps', title: 'Apps', about: 'Get the apps, and pair one', anchor: 'apps', sizes: ANY, size: 'full' },
] as const satisfies readonly DashWidget[];

export type DashWidgetId = (typeof DASH_WIDGETS)[number]['id'];

export const dashWidget = (id: string): (DashWidget & { id: DashWidgetId }) | undefined => DASH_WIDGETS.find(w => w.id === id);
