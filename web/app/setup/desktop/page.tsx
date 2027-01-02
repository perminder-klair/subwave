import DesktopApp from '@/components/setup/DesktopApp';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Setup · Desktop app',
  description:
    'Start a SUB/WAVE station without a terminal: the desktop app installs it on your Mac, Linux or Windows computer, starts it, and tunes in.',
  path: '/setup/desktop',
});

export default function DesktopAppSetupPage() {
  return <DesktopApp />;
}
