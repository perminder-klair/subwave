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

// /download's two working parts: the headline and one button for the computer
// the visitor is on, and under them every build, a column per system.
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

  // The headline names the visitor's system, so the page says at a glance what
  // the button below it will fetch.
  const headline =
    picked && isDesktop(os)
      ? `Download for ${OS_NAME[os]}.`
      : phone
        ? 'This one is for a computer.'
        : 'Download the desktop app.';

  return (
    <>
      <div className={s.top}>
        <div className={s.lead}>
          <h1 className={s.h1}>{headline}</h1>
          <p className={s.what}>
            The SUB/WAVE desktop app: a player for any station, and the Studio for running your
            own.
          </p>

          {picked && isDesktop(os) ? (
            <>
              <a href={picked.primary.url} className={s.go} onClick={() => setStarted(picked.primary)}>
                <span className={s.goText}>
                  <b>Download</b>
                  <span>{meta(picked.primary)}</span>
                </span>
                <span className={s.goArrow} aria-hidden="true">
                  ↓
                </span>
              </a>
              {picked.others.length > 0 ? (
                <p className={s.others}>
                  {os === 'mac' ? 'Not this Mac?' : 'Another package?'}{' '}
                  {picked.others.map((b, i) => (
                    <span key={b.id}>
                      {i > 0 ? ' · ' : ''}
                      <a href={b.url} onClick={() => setStarted(b)}>
                        {b.label} ({b.kind})
                      </a>
                    </span>
                  ))}
                </p>
              ) : null}
            </>
          ) : phone ? (
            <>
              <a
                href={os === 'ios' ? APP_STORE_URL : GOOGLE_PLAY_URL}
                target="_blank"
                rel="noreferrer"
                className={s.go}
              >
                <span className={s.goText}>
                  <b>{os === 'ios' ? 'Get the iPhone app' : 'Get the Android app'}</b>
                  <span>{os === 'ios' ? 'On the App Store' : 'On Google Play'}</span>
                </span>
                <span className={s.goArrow} aria-hidden="true">
                  ↗
                </span>
              </a>
              <p className={s.others}>The desktop builds are listed below, for when you are at a computer.</p>
            </>
          ) : (
            <p className={s.others}>Pick your computer from the builds below.</p>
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
        <img
          className={s.shot}
          src="/screenshots/apps/desktop.webp"
          alt="The SUB/WAVE desktop app: a track on air, with the booth open beside it"
          width={1400}
          height={943}
          decoding="async"
        />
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
