import { headers } from 'next/headers';
import DownloadPage from '@/components/download/DownloadPage';
import { detectOs, linuxBuildFor } from '@/lib/desktopDownloads';
import { fetchDesktopRelease } from '@/lib/desktopRelease';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Download the desktop app',
  description:
    'Download the SUB/WAVE desktop app for macOS, Windows or Linux: a native player for any station, with the operator’s Studio built in.',
  path: '/download',
});

// Reading the request headers makes this a per-request render, which is what
// lets the first HTML already carry the right button for the visitor's system.
// The release itself is still cached (lib/desktopRelease.ts).
export default async function Page() {
  const h = await headers();
  const ua = h.get('user-agent') ?? '';
  const release = await fetchDesktopRelease();
  return (
    <DownloadPage
      release={release}
      os={detectOs(ua, h.get('sec-ch-ua-platform'))}
      linuxBuild={linuxBuildFor(ua)}
    />
  );
}
