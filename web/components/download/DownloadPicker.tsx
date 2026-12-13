'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  formatSize,
  installHint,
  macArchFrom,
  pickBuilds,
  type BuildId,
  type DesktopBuild,
  type DesktopOs,
  type DesktopRelease,
  type MacArch,
  type VisitorOs,
} from '@/lib/desktopDownloads';
import s from './download.module.css';

// /download's two working parts: the one big button for the computer the
// visitor is on, and under it every build, a column per system.
//
// The server reads the system from the request (page.tsx) and renders the
// right button first time, so nothing shifts on load. Only two things need the
// browser: which Mac it is (the request never says), and an iPad in desktop
// mode, which calls itself a Mac. Both are refined once, after hydration.
//
// A build is a plain link to the release file. GitHub serves it as an
// attachment, so the browser stays on this page and saves the file; the click
// only records which build it was, to show what to do with it.

const APP_STORE_URL = 'https://apps.apple.com/app/sub-wave/id6778786696';
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.getsubwave.app';

const OS_NAME: Record<DesktopOs, string> = { mac: 'macOS', windows: 'Windows', linux: 'Linux' };
const THIS: Record<DesktopOs, string> = {
  mac: 'For this Mac',
  windows: 'For this PC',
  linux: 'For this computer',
};
const SYSTEMS: DesktopOs[] = ['mac', 'windows', 'linux'];

function isDesktop(os: VisitorOs): os is DesktopOs {
  return os === 'mac' || os === 'windows' || os === 'linux';
}

/** The GPU's name, where the browser will say. Used only to spot an Intel Mac. */
function gpuRenderer(): string | undefined {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return undefined;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

interface UaData {
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
}

function meta(b: DesktopBuild): string {
  return [b.label, b.kind, formatSize(b.bytes)].filter(Boolean).join(' · ');
}

export default function DownloadPicker({
  release,
  initialOs,
  linuxBuild,
  released,
}: {
  release: DesktopRelease;
  initialOs: VisitorOs;
  linuxBuild: BuildId;
  /** The release date, already formatted on the server. */
  released?: string;
}) {
  const [os, setOs] = useState<VisitorOs>(initialOs);
  const [macArch, setMacArch] = useState<MacArch>('arm');
  const [started, setStarted] = useState<DesktopBuild | null>(null);

  useEffect(() => {
    if (initialOs !== 'mac') return;
    let live = true;
    (async () => {
      // An iPad asking for the desktop site: a Mac with a touch screen.
      if (navigator.maxTouchPoints > 1) {
        if (live) setOs('ios');
        return;
      }
      const uaData = (navigator as Navigator & { userAgentData?: UaData }).userAgentData;
      const hints = await uaData?.getHighEntropyValues?.(['architecture']).catch(() => undefined);
      const arch = macArchFrom({
        architecture: hints?.architecture,
        renderer: hints?.architecture ? undefined : gpuRenderer(),
      });
      if (live) setMacArch(arch);
    })();
    return () => {
      live = false;
    };
  }, [initialOs]);

  const picked = isDesktop(os) ? pickBuilds(release, os, { macArch, linux: linuxBuild }) : null;
  const phone = os === 'ios' || os === 'android';
  const hint = started ? installHint(started) : null;

  return (
    <>
      <div className={s.panel}>
        <div className={s.main}>
          {picked && isDesktop(os) ? (
            <>
              <p className={s.tag}>
                <span className={s.lamp} aria-hidden="true" />
                {THIS[os]}
              </p>
              <a href={picked.primary.url} className={s.go} onClick={() => setStarted(picked.primary)}>
                <span className={s.goText}>
                  <b>Download for {OS_NAME[os]}</b>
                  <span>{meta(picked.primary)}</span>
                </span>
                <span className={s.goArrow} aria-hidden="true">
                  ↓
                </span>
              </a>
              {picked.others.length > 0 ? (
                <ul className={s.alts}>
                  {picked.others.map((b) => (
                    <li key={b.id}>
                      <a href={b.url} className={s.alt} onClick={() => setStarted(b)}>
                        <b>{b.label}</b>
                        <span>
                          {b.kind}
                          {b.bytes ? ` · ${formatSize(b.bytes)}` : ''}
                        </span>
                        <i aria-hidden="true">↓</i>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : phone ? (
            <>
              <p className={s.tag}>
                <span className={s.lamp} aria-hidden="true" />
                {os === 'ios' ? 'For this iPhone or iPad' : 'For this phone'}
              </p>
              <a
                href={os === 'ios' ? APP_STORE_URL : GOOGLE_PLAY_URL}
                target="_blank"
                rel="noreferrer"
                className={s.go}
              >
                <span className={s.goText}>
                  <b>{os === 'ios' ? 'Get it on the App Store' : 'Get it on Google Play'}</b>
                  <span>The desktop app is for a computer. Its builds are listed below.</span>
                </span>
                <span className={s.goArrow} aria-hidden="true">
                  ↗
                </span>
              </a>
            </>
          ) : (
            <>
              <p className={s.tag}>
                <span className={s.lamp} aria-hidden="true" />
                Pick your computer
              </p>
              <ul className={s.alts}>
                {SYSTEMS.map((sys) => {
                  const p = pickBuilds(release, sys, { macArch, linux: linuxBuild });
                  return p ? (
                    <li key={sys}>
                      <a href={p.primary.url} className={s.alt} onClick={() => setStarted(p.primary)}>
                        <b>{OS_NAME[sys]}</b>
                        <span>{meta(p.primary)}</span>
                        <i aria-hidden="true">↓</i>
                      </a>
                    </li>
                  ) : null;
                })}
              </ul>
            </>
          )}

          <div className={s.status} role="status" aria-live="polite">
            {started && hint ? (
              <>
                <p>
                  <b>Your download has started.</b> {hint.text}
                </p>
                {hint.command ? <code className={s.cmd}>{hint.command}</code> : null}
                <p className={s.retry}>
                  Nothing happened? <a href={started.url}>Get {started.fileName} again</a>.
                </p>
              </>
            ) : null}
          </div>

          <p className={s.ver}>
            Version {release.version}
            {released ? ` · ${released}` : ''} ·{' '}
            <a href={release.notesUrl} target="_blank" rel="noreferrer">
              Release notes ↗
            </a>
          </p>
        </div>
        <div className={s.shot} aria-hidden="true">
          <img src="/screenshots/apps/desktop.webp" alt="" width={1400} height={943} decoding="async" />
        </div>
      </div>

      <section className={s.all} aria-labelledby="all-builds">
        <h2 id="all-builds" className={s.allHead}>
          Every build
        </h2>
        <div className={s.cols}>
          {SYSTEMS.map((sys) => {
            const builds = release.builds.filter((b) => b.os === sys);
            const here = os === sys;
            return (
              <div key={sys} className={cn(s.col, here && s.colHere)}>
                <h3 className={s.colHead}>
                  {OS_NAME[sys]}
                  {here ? <span className={s.here}>This computer</span> : null}
                </h3>
                {builds.length > 0 ? (
                  <ul className={s.rows}>
                    {builds.map((b) => (
                      <li key={b.id}>
                        <a href={b.url} className={s.row} onClick={() => setStarted(b)}>
                          <span className={s.rowName}>
                            <b>{b.label}</b>
                            <span>
                              {b.kind}
                              {b.bytes ? ` · ${formatSize(b.bytes)}` : ''}
                            </span>
                          </span>
                          <i aria-hidden="true">↓</i>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={s.none}>No build in this release.</p>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
