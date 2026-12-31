// Moves a station's installed copy of a bundled sound on to the version this
// release ships. Defaults are copied into the state dir once, so without this a
// station keeps the first version it ever booted with.
//
// Only a byte-for-byte copy of a version we shipped is replaced: anything else is
// the station's own audio (generated, restored, swapped by hand) and stays. That
// also makes it safe at every boot, since a refreshed file no longer matches.
//
// Replacing a file under sounds/? Add the OLD file's sha256 here
// (`git show <ref>:sounds/... | sha256sum`), or running stations never get the
// new one.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../util/atomic-file.js';

export const RETIRED_SOUNDS = new Set([
  'baa1cb8ab77f13658fe6518139eba3c89b5750fda286e519cc6ee680b0687715', // bed.mp3
  '48c3770b6f61b5977d64dbccd232a1bdebf000eb9e3f3e997da58012af26aecb', // station_ident_default.wav
  '68f7dad404130e477230e55552791dd147a8219a8bca24241b4cb0b7ec412743', // sfx/airhorn.mp3
  '51ba4d3948a6ea2705f4caa6b672ba278d1485b3335b0bb4e9641fe685e2233a', // sfx/applause.mp3
  'ab92b775186716cab8e6c35c8ac4adc142ca0fa9fe6b8e86c8f17b82af50c573', // sfx/drum-roll.mp3
  '5437201b258b325aa465e954fcb4d04536cf367ef1a0652b5644b07efe5a8976', // sfx/record-scratch.mp3
  'df0a19e7692be07dcf9b31a7f0709cdfcb77fced013275cd5f7d90423663177c', // sfx/vinyl-stop.mp3
  '98863693e5cfeda62d21cd0d503830a5a3d8267a662aab7aa5aed7fc73a32a35', // sfx/whoosh.mp3
]);

export const soundHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// True when `installed` was a retired version and is now `bundled`. Never throws:
// a file that cannot be read or replaced leaves the station with what it has. The
// replace is a rename, so a mixer already playing the old file finishes it.
export async function refreshBundled(installed: string, bundled: string): Promise<boolean> {
  try {
    if (!RETIRED_SOUNDS.has(soundHash(await readFile(installed)))) return false;
    await writeFileAtomic(installed, await readFile(bundled));
    return true;
  } catch (err) {
    console.warn(`[imaging] kept the installed ${installed}: ${(err as Error).message}`);
    return false;
  }
}
