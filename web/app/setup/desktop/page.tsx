import DesktopApp from '@/components/setup/DesktopApp';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Setup · Desktop app',
  description:
    'Start a SUB/WAVE station without a terminal: the desktop app installs it in Docker on your Mac or Linux machine, starts it, and tunes in.',
  path: '/setup/desktop',
});

export default function DesktopAppSetupPage() {
  return <DesktopApp />;
}
