// /download's reading of a desktop release: which file is which build, which
// build a visitor gets, and what is refused (a file from anywhere but the
// release repo, a format the page does not know).
//
// Run: npm test -- desktopDownloads

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyAsset,
  detectOs,
  formatSize,
  installHint,
  linuxBuildFor,
  macArchFrom,
  parseRelease,
  pickBuilds,
} from './desktopDownloads';

const BASE = 'https://github.com/getsubwave/subwave-desktop/releases/download/v0.12.0/';
const asset = (name: string, size = 7_000_000, url = BASE + name) => ({
  name,
  size,
  browser_download_url: url,
});

// The files v0.12.0 shipped, in the order the API lists them.
const V012 = {
  tag_name: 'v0.12.0',
  published_at: '2026-11-15T13:24:59Z',
  html_url: 'https://github.com/getsubwave/subwave-desktop/releases/tag/v0.12.0',
  assets: [
    asset('SUBWAVE-Player-0.12.0-intel.dmg', 7_578_190),
    asset('SUBWAVE-Player-0.12.0-linux-x64.deb', 7_071_884),
    asset('SUBWAVE-Player-0.12.0-linux-x64.pkg.tar.zst', 5_700_200),
    asset('SUBWAVE-Player-0.12.0-linux-x64.rpm', 7_258_547),
    asset('SUBWAVE-Player-0.12.0-linux-x64.tar.gz', 7_128_666),
    asset('SUBWAVE-Player-0.12.0-windows-x64.zip', 6_304_579),
    asset('SUBWAVE-Player-0.12.0.dmg', 7_116_001),
  ],
};

test('each shipped file is its own build', () => {
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0.dmg'), 'mac-arm');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-intel.dmg'), 'mac-intel');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-windows-x64.zip'), 'windows-zip');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-linux-x64.deb'), 'linux-deb');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-linux-x64.rpm'), 'linux-rpm');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-linux-x64.pkg.tar.zst'), 'linux-arch');
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-linux-x64.tar.gz'), 'linux-tar');
});

test('a file the page does not know is left out, not guessed', () => {
  assert.equal(classifyAsset('checksums.txt'), null);
  assert.equal(classifyAsset('SUBWAVE-Player-0.12.0-source.tar.gz'), null);
  assert.equal(classifyAsset('SUBWAVE-0.13.0-macos-aarch64.tar.gz'), null);
  assert.equal(classifyAsset('SHA256SUMS-windows.txt'), null);
  assert.equal(classifyAsset('latest.json'), null);
  // "darwin" holds "win"; it is not a Windows file.
  assert.equal(classifyAsset('SUBWAVE-1.0.0-darwin.zip'), null);
});

const V013_BASE = 'https://github.com/getsubwave/subwave-desktop/releases/download/v0.13.0/';
const a13 = (name: string, size = 30_000_000) => asset(name, size, V013_BASE + name);
// The files v0.13.0 shipped: one universal .dmg, the updater's own files.
const V013 = {
  tag_name: 'v0.13.0',
  assets: [
    a13('latest.json', 2090),
    a13('latest.json.sig', 89),
    a13('release.json', 47),
    a13('SHA256SUMS-linux.txt', 381),
    a13('SHA256SUMS-windows.txt', 206),
    a13('SUBWAVE-0.13.0-amd64.deb', 34_592_164),
    a13('SUBWAVE-0.13.0-linux-x86_64.tar.gz', 42_561_889),
    a13('SUBWAVE-0.13.0-macos-aarch64.tar.gz', 79_932_312),
    a13('SUBWAVE-0.13.0-macos-x86_64.tar.gz', 79_932_312),
    a13('SUBWAVE-0.13.0-windows-x86_64-setup.exe', 23_199_918),
    a13('SUBWAVE-0.13.0-windows-x86_64.zip', 30_706_055),
    a13('SUBWAVE-0.13.0-x86_64.AppImage', 41_023_992),
    a13('SUBWAVE-0.13.0-x86_64.rpm', 36_336_776),
    a13('SUBWAVE-0.13.0.dmg', 86_389_371),
  ],
};

test('one .dmg with no Intel one beside it is the universal build', () => {
  const r = parseRelease(V013);
  assert.ok(r);
  assert.deepEqual(
    r.builds.map((b) => b.id),
    ['mac-universal', 'windows-installer', 'windows-zip', 'linux-deb', 'linux-rpm', 'linux-appimage', 'linux-tar'],
  );
  // Every Mac gets it, whatever the browser says about the chip.
  assert.equal(pickBuilds(r, 'mac', { macArch: 'intel' })?.primary.fileName, 'SUBWAVE-0.13.0.dmg');
  assert.deepEqual(pickBuilds(r, 'mac')?.others, []);
  assert.equal(pickBuilds(r, 'windows')?.primary.fileName, 'SUBWAVE-0.13.0-windows-x86_64-setup.exe');
  const appImage = r.builds.find((b) => b.id === 'linux-appimage');
  assert.ok(appImage);
  assert.equal(installHint(appImage).command, 'chmod +x SUBWAVE-0.13.0-x86_64.AppImage && ./SUBWAVE-0.13.0-x86_64.AppImage');
});

test('a release reads in display order, whatever order the API lists it in', () => {
  const r = parseRelease(V012);
  assert.ok(r);
  assert.equal(r.version, '0.12.0');
  assert.equal(r.publishedAt, '2026-11-15T13:24:59Z');
  assert.equal(r.notesUrl, V012.html_url);
  assert.deepEqual(
    r.builds.map((b) => b.id),
    ['mac-arm', 'mac-intel', 'windows-zip', 'linux-deb', 'linux-rpm', 'linux-arch', 'linux-tar'],
  );
  assert.equal(r.builds[0]?.url, `${BASE}SUBWAVE-Player-0.12.0.dmg`);
  assert.equal(r.builds[0]?.bytes, 7_116_001);
});

test('a file hosted anywhere but the release repo is never offered', () => {
  const r = parseRelease({
    tag_name: 'v1.0.0',
    assets: [
      asset('SUBWAVE-Player-1.0.0.dmg', 1, 'https://evil.example/SUBWAVE-Player-1.0.0.dmg'),
      asset('SUBWAVE-Player-1.0.0-intel.dmg', 1, 'https://github.com/someone/else/releases/download/v1/x.dmg'),
      asset('SUBWAVE-Player-1.0.0-windows-x64.zip'),
    ],
  });
  assert.deepEqual(r?.builds.map((b) => b.id), ['windows-zip']);
});

test('an answer with nothing to download is no release', () => {
  assert.equal(parseRelease(null), null);
  assert.equal(parseRelease({ message: 'API rate limit exceeded' }), null);
  assert.equal(parseRelease({ tag_name: 'v1.0.0', assets: [] }), null);
  assert.equal(parseRelease({ tag_name: 'v1.0.0', assets: [asset('notes.txt')] }), null);
});

test('a missing date or notes link degrades, it does not fail the release', () => {
  const r = parseRelease({ tag_name: 'v1.0.0', published_at: 'soon', assets: [asset('a-windows-x64.zip')] });
  assert.ok(r);
  assert.equal(r.publishedAt, undefined);
  assert.equal(r.notesUrl, 'https://github.com/getsubwave/subwave-desktop/releases/latest');
});

test('the system comes from the platform hint first, then the user agent', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
  const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
  const linux = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  assert.equal(detectOs(mac), 'mac');
  assert.equal(detectOs(win), 'windows');
  assert.equal(detectOs(linux), 'linux');
  // Android's user agent says Linux too; it must not get a Linux package.
  assert.equal(detectOs(android), 'android');
  assert.equal(detectOs(iphone), 'ios');
  assert.equal(detectOs(''), 'unknown');
  assert.equal(detectOs(win, '"macOS"'), 'mac');
  assert.equal(detectOs(linux, '"Chrome OS"'), 'linux');
});

test('a Linux visitor gets .deb unless the user agent names another family', () => {
  assert.equal(linuxBuildFor('Mozilla/5.0 (X11; Linux x86_64)'), 'linux-deb');
  assert.equal(linuxBuildFor('Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0)'), 'linux-deb');
  assert.equal(linuxBuildFor('Mozilla/5.0 (X11; Fedora; Linux x86_64; rv:133.0)'), 'linux-rpm');
});

test('a Mac is Apple silicon unless something says Intel', () => {
  assert.equal(macArchFrom({}), 'arm');
  assert.equal(macArchFrom({ architecture: 'x86' }), 'intel');
  assert.equal(macArchFrom({ architecture: 'arm', renderer: 'Intel Iris' }), 'arm');
  assert.equal(macArchFrom({ renderer: 'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 655)' }), 'intel');
  assert.equal(macArchFrom({ renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro)' }), 'arm');
  assert.equal(macArchFrom({ renderer: 'Apple GPU' }), 'arm');
});

test('the big button takes the preferred build and lists the rest', () => {
  const r = parseRelease(V012);
  assert.ok(r);
  const intel = pickBuilds(r, 'mac', { macArch: 'intel' });
  assert.equal(intel?.primary.id, 'mac-intel');
  assert.deepEqual(intel?.others.map((b) => b.id), ['mac-arm']);
  const rpm = pickBuilds(r, 'linux', { linux: 'linux-rpm' });
  assert.equal(rpm?.primary.id, 'linux-rpm');
  assert.deepEqual(rpm?.others.map((b) => b.id), ['linux-deb', 'linux-arch', 'linux-tar']);
  assert.equal(pickBuilds(r, 'windows')?.primary.id, 'windows-zip');
});

test('a system the release has no file for gets no button', () => {
  const r = parseRelease({ tag_name: 'v1.0.0', assets: [asset('a-windows-x64.zip')] });
  assert.ok(r);
  assert.equal(pickBuilds(r, 'mac'), null);
  // A preferred build that is missing falls back to the system's first file.
  const only = parseRelease({ tag_name: 'v1.0.0', assets: [asset('a-intel.dmg')] });
  assert.ok(only);
  assert.equal(pickBuilds(only, 'mac', { macArch: 'arm' })?.primary.id, 'mac-intel');
});

test('sizes read the way a file manager shows them', () => {
  assert.equal(formatSize(7_116_001), '7.1 MB');
  assert.equal(formatSize(123_456_789), '123 MB');
  assert.equal(formatSize(512_000), '512 KB');
  assert.equal(formatSize(0), '');
  assert.equal(formatSize(Number.NaN), '');
});

test('a Linux package names its own file in the install command', () => {
  const r = parseRelease(V012);
  assert.ok(r);
  const deb = r.builds.find((b) => b.id === 'linux-deb');
  assert.ok(deb);
  assert.equal(installHint(deb).command, 'sudo apt install ./SUBWAVE-Player-0.12.0-linux-x64.deb');
  const dmg = r.builds.find((b) => b.id === 'mac-arm');
  assert.ok(dmg);
  assert.equal(installHint(dmg).command, undefined);
});
