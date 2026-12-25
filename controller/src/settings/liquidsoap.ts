// One value per text file. Liquidsoap reads them once at mixer startup, so a
// change needs a restart; update() rewrites them on every save. A few are read
// by the Icecast renderers (docker/broadcast-entrypoint.sh, the AIO's
// supervisor.sh) instead, as marked. The renderers also read the three stream
// bitrates, to size each burst, and hand them on as SUBWAVE_*_BITRATE (#2143);
// radio.liq reads those files itself only when run without that handoff.

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { STATE_DIR } from '../config.js';
import { DEFAULTS } from './defaults.js';
// Pure policy module — no settings import of its own, so this stays acyclic.
import { mixerJingleRatioFile } from '../broadcast/jingle-rotate.js';
// Hosted stations: the station's bitrate ceiling (SUBWAVE_MAX_BITRATE).
import { capStreamBitrates } from '../setup/hosted.js';
// Pure, zod-only below it, like this module's other imports: no settings cycle.
import { hotMixStretchWanted } from '../music/hot-mix-policy.js';

export const LIQ_JINGLE_RATIO_PATH = `${STATE_DIR}/liquidsoap_jingle_ratio.txt`;
export const LIQ_CROSSFADE_PATH = `${STATE_DIR}/liquidsoap_crossfade.txt`;
// radio.liq's `smooth_add` `p` on the heavy voice layer and the light intro one.
export const LIQ_DUCK_VOICE_PATH = `${STATE_DIR}/liquidsoap_duck_voice.txt`;
export const LIQ_DUCK_INTRO_PATH = `${STATE_DIR}/liquidsoap_duck_intro.txt`;
// Plain crossfade curve (transitions.equalPowerCrossfade). Same read-once lifecycle.
export const LIQ_EQUAL_POWER_CROSSFADE_PATH = `${STATE_DIR}/liquidsoap_equal_power_crossfade.txt`;
export const LIQ_ARCHIVE_ENABLED_PATH = `${STATE_DIR}/liquidsoap_archive_enabled.txt`;
// DJ Hot Mix: whether radio.liq builds its tempo stretch (HOT MIX SEAMS).
// Derived, not a setting: "true" while any show has Hot Mix on
// (music/hot-mix-policy.ts). In STATE_DIR like every file here, which is the
// active station's own directory on a multi-station install (config.ts).
export const LIQ_HOTMIX_PATH = `${STATE_DIR}/liquidsoap_hotmix.txt`;

// Brings liquidsoap_hotmix.txt in line with the saved shows, writing only on a
// change. Absent reads as off in radio.liq, so a station that never had a Hot
// Mix show gets no file at all: off writes "false" only over a file that says
// otherwise. True when it wrote, so a caller can say the mixer needs a restart
// to build or drop the stretch (read once at startup); nothing here restarts.
export async function reconcileHotMixFile(s: { shows?: unknown }): Promise<boolean> {
  const want = hotMixStretchWanted(s) ? 'true' : 'false';
  let onDisk: string | null;
  try {
    onDisk = (await readFile(LIQ_HOTMIX_PATH, 'utf8')).trim();
  } catch {
    onDisk = null;
  }
  if (onDisk === want || (onDisk === null && want === 'false')) return false;
  await writeFile(LIQ_HOTMIX_PATH, want);
  return true;
}
export const LIQ_ARCHIVE_BITRATE_PATH = `${STATE_DIR}/liquidsoap_archive_bitrate.txt`;
export const LIQ_OPUS_ENABLED_PATH = `${STATE_DIR}/liquidsoap_opus_enabled.txt`;
const LIQ_OPUS_BITRATE_PATH = `${STATE_DIR}/liquidsoap_opus_bitrate.txt`;
const LIQ_FLAC_ENABLED_PATH = `${STATE_DIR}/liquidsoap_flac_enabled.txt`;
const LIQ_AAC_ENABLED_PATH = `${STATE_DIR}/liquidsoap_aac_enabled.txt`;
const LIQ_AAC_BITRATE_PATH = `${STATE_DIR}/liquidsoap_aac_bitrate.txt`;
export const LIQ_STREAM_BITRATE_PATH = `${STATE_DIR}/liquidsoap_stream_bitrate.txt`;
// Entrypoint, not radio.liq: sizes Icecast's <burst-size> at broadcast boot.
export const LIQ_STREAM_BUFFER_SECONDS_PATH = `${STATE_DIR}/liquidsoap_stream_buffer_seconds.txt`;
// Entrypoint's too — Icecast <limits><clients>. The one file here that can
// LOSE: env ICECAST_MAX_CLIENTS wins, and the entrypoint logs which it took.
export const LIQ_ICECAST_MAX_CLIENTS_PATH = `${STATE_DIR}/liquidsoap_icecast_max_clients.txt`;
const LIQ_STATION_NAME_PATH = `${STATE_DIR}/liquidsoap_station_name.txt`;
// Live mic (S20): whether radio.liq builds its harbor input, and the password
// the controller connects with. The password is made once and never shown:
// only the controller and the mixer read it, and the harbor port is never
// published outside the station's own network.
const LIQ_MIC_ENABLED_PATH = `${STATE_DIR}/liquidsoap_mic_enabled.txt`;
export const LIQ_MIC_PASSWORD_PATH = `${STATE_DIR}/liquidsoap_mic_password.txt`;

/** The harbor password the mixer was started with, or null when there is none.
 *  The relay reads it this way: one made here now would not be the one the
 *  running mixer holds, and the harbor would refuse it. */
export async function readMicPassword(): Promise<string | null> {
  try {
    const kept = (await readFile(LIQ_MIC_PASSWORD_PATH, 'utf8')).trim();
    return kept.length >= 16 ? kept : null;
  } catch {
    return null;
  }
}

/** The mixer's harbor password for the live mic, made on first need (written
 *  with the settings, before the mixer that reads it starts). */
export async function micPassword(): Promise<string> {
  const kept = await readMicPassword();
  if (kept) return kept;
  const made = randomBytes(24).toString('hex');
  // Readable like the other liquidsoap_*.txt files: the mixer runs as its own
  // user. The port it opens is internal to the station's network.
  await writeFile(LIQ_MIC_PASSWORD_PATH, made, { mode: 0o644 });
  return made;
}
// Entrypoint + AIO supervisor, not liquidsoap: only the literal 'true' renders
// the per-mount <authentication type="url"> blocks into icecast.xml.
export const ICECAST_LISTENER_AUTH_PATH = `${STATE_DIR}/icecast_listener_auth.txt`;

// The six listener-mount files, as the encoders must get them: the saved
// stream settings through a hosted station's bitrate ceiling. The archive is a
// local recording, not served to listeners, so it isn't capped. One list for
// the save below and the boot reconcile after it, so the two can't disagree.
function streamMountFiles(saved): [path: string, contents: string][] {
  const stream = capStreamBitrates(saved);
  return [
    [LIQ_OPUS_ENABLED_PATH, stream.opusEnabled ? 'true' : 'false'],
    [LIQ_OPUS_BITRATE_PATH, String(stream.opusBitrate)],
    [LIQ_FLAC_ENABLED_PATH, stream.flacEnabled ? 'true' : 'false'],
    [LIQ_AAC_ENABLED_PATH, stream.aacEnabled ? 'true' : 'false'],
    [LIQ_AAC_BITRATE_PATH, String(stream.aacBitrate)],
    [LIQ_STREAM_BITRATE_PATH, String(stream.bitrate)],
  ];
}

// Boot (settings.ensureLiquidsoapSettingsFile): rewrite each listener-mount
// file that disagrees with streamMountFiles(). A hosted station's ceiling is
// env, so it changes with no save to write it: a lowered ceiling must not leave
// 320 kbps and FLAC on disk, nor a raised one the old cap. Self-hosted, the
// files only disagree after a hand edit of settings.json, which this now
// carries through as a save would. These six only: the jingle ratio keeps its
// only-if-missing rule (broadcast/jingle-rotate.ts says why). The mixer reads
// them at its next start. Returns the basenames it rewrote.
export async function reconcileStreamMountFiles(s): Promise<string[]> {
  const rewrote: string[] = [];
  for (const [path, contents] of streamMountFiles(s.stream)) {
    let onDisk: string | null;
    try {
      onDisk = (await readFile(path, 'utf8')).trim();
    } catch {
      onDisk = null;
    }
    if (onDisk === contents) continue;
    await writeFile(path, contents);
    rewrote.push(basename(path));
  }
  return rewrote;
}

export async function writeLiquidsoapSettings(s) {
  // Not `s.jingleRatio` directly: with `jingleRotate: 'controller'` the mixer's
  // own rotate is switched off here (0 — #997's documented "jingles off"
  // value, so radio.liq needs no change) and the controller counts the tracks
  // instead. One resolver for both sides, so "the mixer is rotating" and "the
  // controller is rotating" cannot disagree. See broadcast/jingle-rotate.ts.
  await writeFile(LIQ_JINGLE_RATIO_PATH, mixerJingleRatioFile(s));
  await writeFile(LIQ_CROSSFADE_PATH, String(s.crossfadeDuration));
  // Defaulted like `station`: `undefined` in the handoff file unducks the DJ.
  await writeFile(LIQ_DUCK_VOICE_PATH, String(s.ducking?.voice ?? DEFAULTS.ducking.voice));
  await writeFile(LIQ_DUCK_INTRO_PATH, String(s.ducking?.intro ?? DEFAULTS.ducking.intro));
  // Only an explicit true writes "true": absent or malformed stays linear.
  await writeFile(LIQ_EQUAL_POWER_CROSSFADE_PATH, String(s.transitions?.equalPowerCrossfade === true));
  await reconcileHotMixFile(s);
  await writeFile(LIQ_ARCHIVE_ENABLED_PATH, s.archive.enabled ? 'true' : 'false');
  await writeFile(LIQ_ARCHIVE_BITRATE_PATH, String(s.archive.bitrate));
  // The listener-facing mounts, under a hosted station's bitrate ceiling.
  for (const [path, contents] of streamMountFiles(s.stream)) await writeFile(path, contents);
  await writeFile(LIQ_STREAM_BUFFER_SECONDS_PATH, String(s.stream.bufferSeconds));
  await writeFile(LIQ_ICECAST_MAX_CLIENTS_PATH, String(s.stream.maxListeners));
  await writeFile(LIQ_STATION_NAME_PATH, s.station || DEFAULTS.station);
  if (s.mic?.enabled === true) await micPassword();
  await writeFile(LIQ_MIC_ENABLED_PATH, s.mic?.enabled === true ? 'true' : 'false');
  await writeFile(
    ICECAST_LISTENER_AUTH_PATH,
    s.privacy?.listenerAuth ? 'true' : 'false',
  );
}

