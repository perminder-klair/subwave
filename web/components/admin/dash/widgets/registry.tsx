'use client';

// What draws each widget of the catalog. A widget takes no props: it reads `useDash()` and makes
// its own requests, so it works wherever it is put, and one that is not put
// anywhere asks for nothing.

import type { ComponentType } from 'react';
import { AppsCard } from '../AppsCard';
import { BoothLogCard } from '../BoothLogCard';
import { useDash } from '../DashContext';
import { useDashLayout } from '../DashLayout';
import { SteerCard } from '../SteerCard';
import { TakeoverCard } from '../TakeoverCard';
import { BroadcastWidget } from './BroadcastWidget';
import { DoctorWidget } from './DoctorWidget';
import { LibraryCoverageWidget } from './LibraryCoverageWidget';
import { ListenersWidget } from './ListenersWidget';
import { MixingDeskWidget } from './MixingDeskWidget';
import { RequestsWidget } from './RequestsWidget';
import { ScheduleTodayWidget } from './ScheduleTodayWidget';
import { SegmentsWidget } from './SegmentsWidget';
import { SkylineWidget } from './SkylineWidget';
import { TalkDeskWidget } from './TalkDeskWidget';
import type { DashWidgetId } from './catalog';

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

function AppsWidget() {
  const { removeNow } = useDashLayout();
  return <AppsCard onHide={() => { void removeNow('apps'); }} />;
}

export const DASH_COMPONENTS: Record<DashWidgetId, ComponentType> = {
  'mixing-desk': MixingDeskWidget,
  'talk-desk': TalkDeskWidget,
  'booth-log': BoothLogWidget,
  segments: SegmentsWidget,
  steer: SteerWidget,
  takeover: TakeoverWidget,
  broadcast: BroadcastWidget,
  listeners: ListenersWidget,
  requests: RequestsWidget,
  doctor: DoctorWidget,
  'library-coverage': LibraryCoverageWidget,
  'schedule-today': ScheduleTodayWidget,
  skyline: SkylineWidget,
  apps: AppsWidget,
};
