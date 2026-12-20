// Offline render fixture for the Stem Beats handoff, written by the same
// annotation writers as the queue drain (queue.ts handoffUri): the outgoing
// track X cued out with the clip lead, the lead clip (annotated as X, leading
// into Y), the entry clip (annotated as Y), and Y cued in with its probed
// cue-in landing. fx-render-test.sh stembeats renders it.
// Usage: stem-beats-chain-fixture.ts <blend-start-sec> <resume-sec> <y-file>:
// where the lead clip starts in X and where the entry clip hands back in Y,
// the two points stem-beats.ts turns into cues with clipSeamCues. Run with
// MUSIC_LIBRARY_PATH the directory holding p.wav, x.wav, lead.wav, entry.wav
// and Y, which the harness bind-mounts into its mixer.
import { getAnnotatedUri, getClipUri } from '../src/music/subsonic.js';
import { CLIP_SEAM_CROSS_SEC, clipSeamCues } from '../src/broadcast/stem-seam.js';
import { probeCueLanding } from '../src/music/cue-landing.js';
import { _markLibraryMountProven } from '../src/music/library-mount.js';

const dir = process.env.MUSIC_LIBRARY_PATH as string;
_markLibraryMountProven(dir);

const [blendStartSec, inCueSec] = process.argv.slice(2, 4).map(Number);
const yFile = process.argv[4];
if (!Number.isFinite(blendStartSec) || !Number.isFinite(inCueSec) || !yFile) {
  throw new Error('Expected the blend start and the resume point, in seconds, and Y\'s file');
}
const { outCueSec: outCue, inCueSec: inCue } = clipSeamCues({ blendStartSec, inCueSec });
const track = (title: string, path: string, crossSec?: number) =>
  ({ id: title, title, artist: 'Stem Beats fixture', path, ...(crossSec != null ? { crossSec } : {}) });
const x = track('X', 'x.wav', CLIP_SEAM_CROSS_SEC);
const y = track('Y', yFile);
const landing = await probeCueLanding(`${dir}/${yFile}`, inCue, { timeoutMs: 10000 });
const cueLateSec = landing.ok ? landing.lateSec : null;
console.log(JSON.stringify({
  crossSec: CLIP_SEAM_CROSS_SEC,
  outCue,
  inCue,
  cueLateSec,
  cueLanding: landing.ok ? `${landing.codec} ok` : `${landing.codec}: ${landing.reason}`,
  libraryPath: dir,
  uris: [
    getAnnotatedUri(track('P', 'p.wav')),
    getAnnotatedUri(x, { cueOutSec: outCue, clipLeadSec: CLIP_SEAM_CROSS_SEC }),
    getClipUri(x, `${dir}/lead.wav`, CLIP_SEAM_CROSS_SEC, y.id),
    getClipUri(y, `${dir}/entry.wav`, CLIP_SEAM_CROSS_SEC),
    getAnnotatedUri(y, { cueInSec: inCue, clipCueLateSec: cueLateSec }),
  ],
}));
