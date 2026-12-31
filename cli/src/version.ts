// Version-pin helpers, shared by `subwave init` (writes the pin) and
// `subwave update` (moves it). The binary's embedded compose files are frozen at
// its build tag while their image refs resolve `${SUBWAVE_VERSION:-latest}`, so
// pinning to the CLI's own release keeps the two in lockstep.

import { CLI_VERSION } from './assets.ts';
import { envAssignments } from './util.ts';

// publish-images.yml tags images with bare semver (git `v0.35.0` → image
// `0.35.0`), which is what CLI_VERSION holds. Anything that doesn't look like a
// published release returns null so the caller stays on :latest.
export function cliImageTag(): string | null {
  const v = CLI_VERSION.trim().replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+/.test(v)) return null;
  if (v === '0.0.0' || v.startsWith('0.0.0-')) return null;
  return v;
}

// Edits only the pin line, leaving the rest of the file byte-for-byte intact.
// null means nothing to do: no pin line, the pin already equals `target`, the
// pin is newer than `target` (pinAhead), or the pin follows a non-version tag
// (`latest`, `sha-…`), which is a deliberate follow mode and must never become a
// fixed pin.
export function movePinInEnv(
  envText: string,
  target: string,
): { text: string; from: string } | null {
  const lines = envText.split('\n');
  // The last assignment, as compose reads the file: with a duplicated pin
  // compose takes the last one, so that's the only line whose move takes effect,
  // and a line inside another key's multi-line quoted value is not a pin.
  const pin = envAssignments(envText).filter((a) => a.key === 'SUBWAVE_VERSION').pop();
  if (!pin || pin.lines !== 1) return null;
  // Compose also reads an `export SUBWAVE_VERSION=` line and a CRLF one, so those
  // move too, keeping their prefix and line end.
  const m = (lines[pin.line] as string).match(/^(\s*(?:export\s+)?)SUBWAVE_VERSION\s*=([^\r]*)(\r?)$/);
  if (!m) return null;
  // Read as compose reads it, comment and quotes gone: `from` is the version
  // compose was actually running, and it's what update.ts reports. A pin built
  // from a variable (`${TAG}`) is the operator's own indirection: leave it.
  const current = pin.value;
  if (pin.raw.includes('$')) return null;
  // Only migrate a concrete version pin (`0.35.0`, `0.35`, `v0.35.0`).
  if (!/^v?\d+\.\d+/.test(current)) return null;
  if (current === target || isNewer(current, target)) return null;
  lines[pin.line] = `${m[1] ?? ''}SUBWAVE_VERSION=${target}${m[3] ?? ''}`;
  return { text: lines.join('\n'), from: current };
}

// The pin, when it names a release newer than `target`. Moving it back would
// downgrade the station, and library.db only migrates forward (docs/updating.md,
// Roll back), so an old binary leaves it alone and says so.
export function pinAhead(envText: string, target: string): string | null {
  const pin = envAssignments(envText).filter((a) => a.key === 'SUBWAVE_VERSION').pop()?.value;
  return pin && isNewer(pin, target) ? pin : null;
}

// False for anything that isn't a version. `1.40` is the newest 1.40.x, so it
// reads as 1.40.0. A final release is newer than its own prerelease.
function isNewer(a: string, b: string): boolean {
  const parse = (v: string) => v.match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(-.+)?$/);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (const i of [1, 2, 3]) {
    const d = Number(x[i] ?? 0) - Number(y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return !x[4] && Boolean(y[4]);
}
