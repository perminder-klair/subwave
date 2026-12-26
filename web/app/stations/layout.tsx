import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import StationsShell from '@/components/stations/StationsShell';

export const metadata: Metadata = {
  title: 'SUB/WAVE — Stations',
  description:
    'Tune across SUB/WAVE stations around the world, hear what each one is playing right now, and add your own.',
};

export default function StationsLayout({ children }: { children: ReactNode }) {
  return <StationsShell>{children}</StationsShell>;
}
