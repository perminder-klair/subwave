import type { Metadata } from 'next';
import DesktopPage from '@/components/desktop/DesktopPage';

export const metadata: Metadata = {
  title: { absolute: 'SUB/WAVE — Desktop' },
  description:
    'The SUB/WAVE desktop app: a native player for any station, the operator’s Studio, and a way to start a station of your own from the same window.',
};

export default function Page() {
  return <DesktopPage />;
}
