'use client';

// The Dash's widgets, by id, and the page they make. A widget takes no props:
// it reads `useDash()` and makes its own requests, so it works wherever it is
// put, and one that is not put anywhere asks for nothing.
//
// An id is written down for good once a layout can be saved, so never rename or
// reuse one.

import type { ComponentType } from 'react';
import { AppsCard } from '../AppsCard';
import { BoothLogCard } from '../BoothLogCard';
import { useDash } from '../DashContext';
import { SteerCard } from '../SteerCard';
import { TakeoverCard } from '../TakeoverCard';
import { BroadcastWidget } from './BroadcastWidget';
import { ListenersWidget } from './ListenersWidget';
import { MixingDeskWidget } from './MixingDeskWidget';
import { RequestsWidget } from './RequestsWidget';
import { SegmentsWidget } from './SegmentsWidget';
import { TalkDeskWidget } from './TalkDeskWidget';

function BoothLogWidget() {
  const { status, tz, locale } = useDash();
  // In air order; the card shows it newest first.
  return <BoothLogCard turns={status?.sessionMessages || []} tz={tz} locale={locale} />;
}

function SteerWidget() {
  const { tz, locale } = useDash();
  return <SteerCard tz={tz} locale={locale} />;
}

function TakeoverWidget() {
  const { tz, locale } = useDash();
  return <TakeoverCard tz={tz} locale={locale} />;
}

export const DASH_WIDGETS = {
  'mixing-desk': MixingDeskWidget,
  'talk-desk': TalkDeskWidget,
  'booth-log': BoothLogWidget,
  segments: SegmentsWidget,
  steer: SteerWidget,
  takeover: TakeoverWidget,
  broadcast: BroadcastWidget,
  listeners: ListenersWidget,
  requests: RequestsWidget,
  apps: AppsCard,
} satisfies Record<string, ComponentType>;

export type DashWidgetId = keyof typeof DASH_WIDGETS;
