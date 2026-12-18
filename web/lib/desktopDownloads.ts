// The desktop app's downloads, as /download shows them. Pure: what a GitHub
// release's files are (which system, which package), which of them fits the
// visitor, and how a size reads. The fetch is in desktopRelease.ts.
//
// Two rules hold the page honest. A file the classifier does not recognise is
// left out, never guessed at, so a new package format shows up as a missing
// row and not as a wrong button. And a file is offered only from the release
// repo's own download path, so nothing in the API answer can point a download
// button anywhere else.
//
// Run: npm test -- desktopDownloads

export const DESKTOP_REPO = 'getsubwave/subwave-desktop';
export const DESKTOP_RELEASES_URL = `https://github.com/${DESKTOP_REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${DESKTOP_REPO}/releases/download/`;

export type DesktopOs = 'mac' | 'windows' | 'linux';
/** What the visitor is on. The phone systems get the store apps, not a build. */
export type VisitorOs = DesktopOs | 'ios' | 'android' | 'unknown';
export type MacArch = 'arm' | 'intel';

export type BuildId =
  | 'mac-arm'
  | 'mac-intel'
  | 'windows-zip'
  | 'windows-installer'
  | 'linux-deb'
  | 'linux-rpm'
  | 'linux-arch'
  | 'linux-tar';

export interface DesktopBuild {
  id: BuildId;
  os: DesktopOs;
  /** Who it is for: "Apple silicon", "Debian, Ubuntu, Mint". */
  label: string;
  /** The package, as its extension: ".dmg". */
  kind: string;
  fileName: string;
  url: string;
  bytes: number;
}

export interface DesktopRelease {
  /** Without the tag's leading "v". */
  version: string;
  /** ISO timestamp, when the API gave one. */
  publishedAt?: string;
  notesUrl: string;
  /** In display order: macOS, Windows, Linux, each system's usual pick first. */
  builds: DesktopBuild[];
}

const ORDER: BuildId[] = [
  'mac-arm',
  'mac-intel',
  'windows-installer',
  'windows-zip',
  'linux-deb',
  'linux-rpm',
  'linux-arch',
  'linux-tar',
];

const DESCRIBE: Record<BuildId, Pick<DesktopBuild, 'os' | 'label' | 'kind'>> = {
  'mac-arm': { os: 'mac', label: 'Apple silicon', kind: '.dmg' },
  'mac-intel': { os: 'mac', label: 'Intel Mac', kind: '.dmg' },
  'windows-installer': { os: 'windows', label: 'Installer, 64-bit', kind: '.exe' },
  'windows-zip': { os: 'windows', label: '64-bit', kind: '.zip' },
  'linux-deb': { os: 'linux', label: 'Debian, Ubuntu, Mint', kind: '.deb' },
  'linux-rpm': { os: 'linux', label: 'Fedora, openSUSE, RHEL', kind: '.rpm' },
  'linux-arch': { os: 'linux', label: 'Arch, Omarchy, Manjaro', kind: '.pkg.tar.zst' },
  'linux-tar': { os: 'linux', label: 'Any distribution', kind: '.tar.gz' },
};

/** Which build a release file is, from its name alone. Null when unknown. */
export function classifyAsset(fileName: string): BuildId | null {
  const n = fileName.toLowerCase();
  if (n.endsWith('.dmg')) return /intel|x64|x86_64/.test(n) ? 'mac-intel' : 'mac-arm';
  if (n.endsWith('.deb')) return 'linux-deb';
  if (n.endsWith('.rpm')) return 'linux-rpm';
  if (n.endsWith('.pkg.tar.zst')) return 'linux-arch';
  if (n.endsWith('.tar.gz') && n.includes('linux')) return 'linux-tar';
  if (n.includes('windows') || n.includes('win')) {
    if (n.endsWith('.zip')) return 'windows-zip';
    if (n.endsWith('.exe') || n.endsWith('.msi')) return 'windows-installer';
  }
  return null;
}

/**
 * A GitHub "latest release" API answer, as the page's release. Null when it
 * holds nothing to download, so the page falls back to the releases link.
 */
export function parseRelease(data: unknown): DesktopRelease | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const tag = typeof d.tag_name === 'string' ? d.tag_name.trim() : '';
  if (!tag || !Array.isArray(d.assets)) return null;

  const found = new Map<BuildId, DesktopBuild>();
  for (const raw of d.assets) {
    if (!raw || typeof raw !== 'object') continue;
    const a = raw as Record<string, unknown>;
    const fileName = typeof a.name === 'string' ? a.name : '';
    const url = typeof a.browser_download_url === 'string' ? a.browser_download_url : '';
    const bytes = Number(a.size);
    if (!fileName || !url.startsWith(DOWNLOAD_PREFIX)) continue;
    const id = classifyAsset(fileName);
    // First file of a kind wins; a release never ships two.
    if (!id || found.has(id)) continue;
    found.set(id, {
      id,
      ...DESCRIBE[id],
      // A Windows installer keeps its real extension (.exe or .msi).
      ...(id === 'windows-installer' ? { kind: fileName.slice(fileName.lastIndexOf('.')).toLowerCase() } : {}),
      fileName,
      url,
      bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    });
  }
  if (found.size === 0) return null;

  const notesUrl =
    typeof d.html_url === 'string' && d.html_url.startsWith(`https://github.com/${DESKTOP_REPO}/`)
      ? d.html_url
      : DESKTOP_RELEASES_URL;
  return {
    version: tag.replace(/^v/i, ''),
    ...(typeof d.published_at === 'string' && !Number.isNaN(Date.parse(d.published_at))
      ? { publishedAt: d.published_at }
      : {}),
    notesUrl,
    builds: ORDER.flatMap((id) => found.get(id) ?? []),
  };
}

/**
 * The visitor's system. `platformHint` is the Sec-CH-UA-Platform header
 * (Chromium only), which is believed over the user-agent string. An iPad in
 * desktop mode says "Macintosh" here; only the browser can tell (touch points).
 */
export function detectOs(userAgent: string, platformHint?: string | null): VisitorOs {
  const hint = (platformHint ?? '').replace(/"/g, '').trim().toLowerCase();
  if (hint === 'macos') return 'mac';
  if (hint === 'windows') return 'windows';
  if (hint === 'android') return 'android';
  if (hint === 'ios') return 'ios';
  if (hint === 'linux' || hint === 'chrome os' || hint === 'chromeos') return 'linux';

  const ua = userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'mac';
  if (/Linux|X11|CrOS/.test(ua)) return 'linux';
  return 'unknown';
}

/** The Linux package a user-agent names, when it names a distribution at all. */
export function linuxBuildFor(userAgent: string): BuildId {
  const ua = userAgent || '';
  if (/Fedora|Red Hat|RHEL|CentOS|SUSE/i.test(ua)) return 'linux-rpm';
  if (/Arch Linux|Manjaro|Omarchy/i.test(ua)) return 'linux-arch';
  return 'linux-deb';
}

/**
 * Which Mac a browser is on. Chromium says outright (`architecture`); a GPU
 * name gives Intel away elsewhere. Safari names neither, and every Mac sold
 * since 2021 is Apple silicon, so that is the answer without evidence.
 */
export function macArchFrom(hints: { architecture?: string; renderer?: string }): MacArch {
  const arch = (hints.architecture ?? '').toLowerCase();
  if (arch === 'arm') return 'arm';
  if (arch === 'x86') return 'intel';
  const gpu = hints.renderer ?? '';
  if (/Apple M\d|Apple GPU/i.test(gpu)) return 'arm';
  if (/Intel|AMD|Radeon|NVIDIA|GeForce/i.test(gpu)) return 'intel';
  return 'arm';
}

/** The build to put on the big button, and the rest of that system's builds. */
export function pickBuilds(
  release: DesktopRelease,
  os: DesktopOs,
  prefer: { macArch?: MacArch; linux?: BuildId } = {},
): { primary: DesktopBuild; others: DesktopBuild[] } | null {
  const mine = release.builds.filter((b) => b.os === os);
  const wanted: BuildId | undefined =
    os === 'mac' ? (prefer.macArch === 'intel' ? 'mac-intel' : 'mac-arm') : os === 'linux' ? prefer.linux : undefined;
  const primary = mine.find((b) => b.id === wanted) ?? mine[0];
  if (!primary) return null;
  return { primary, others: mine.filter((b) => b !== primary) };
}

/** "7.1 MB". Decimal, as Finder and Explorer show a file. Empty when unknown. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  const mb = bytes / 1_000_000;
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** One line on what to do with the file once it has landed. */
export function installHint(build: DesktopBuild): { text: string; command?: string } {
  switch (build.id) {
    case 'mac-arm':
    case 'mac-intel':
      return { text: 'Open the disk image and drag the app into Applications.' };
    case 'windows-installer':
      return { text: 'Open the installer and follow it through.' };
    case 'windows-zip':
      return { text: 'Unzip it, then open the app inside. There is nothing to install.' };
    case 'linux-deb':
      return { text: 'Install it with apt:', command: `sudo apt install ./${build.fileName}` };
    case 'linux-rpm':
      return { text: 'Install it with dnf:', command: `sudo dnf install ./${build.fileName}` };
    case 'linux-arch':
      return { text: 'Install it with pacman:', command: `sudo pacman -U ${build.fileName}` };
    case 'linux-tar':
      return { text: 'Unpack it anywhere:', command: `tar -xzf ${build.fileName}` };
  }
}
