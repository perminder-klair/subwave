// Lets the local Kokoro worker go while the programme is paused, and loads it
// again when the programme resumes.
//
// Once a station has spoken a line in a Kokoro voice, the worker holds the
// model for good: ~590 MB loaded, ~700 MB after a render. While the programme
// is paused (an idle pause, or off air) the DJ writes nothing
// (listeners.djCallsAllowed), so nothing on the station needs it.
//
// The reload starts as the programme resumes, not on the first spoken line: the
// load is 2-5 s, and that line comes after a script has been written for it. A
// line that is quicker waits on the same boot, as the first line after a
// controller start always has. Only a worker this released is loaded again, so
// a station that never speaks Kokoro never loads it.
//
// An operator can still render while paused (a voice preview, a jingle), which
// brings the worker back. So this looks again for as long as the pause lasts,
// and waits out QUIET_MS from the last line: previewing one voice after another
// does not reload the model each time.

const QUIET_MS = 60_000;
const CHECK_MS = 15_000;

interface Deps {
  /** listeners.onProgrammePausedChange */
  onPausedChange: (listener: (paused: boolean) => void) => void;
  /** kokoro.releaseIfQuiet: true when a worker was stopped. */
  releaseIfQuiet: (quietMs: number) => boolean;
  /** kokoro.warm */
  warm: () => Promise<void>;
  log?: (line: string) => void;
  quietMs?: number;
  checkMs?: number;
}

export function startKokoroPauseRelease({
  onPausedChange, releaseIfQuiet, warm,
  log = line => console.log(line), quietMs = QUIET_MS, checkMs = CHECK_MS,
}: Deps): void {
  let timer: NodeJS.Timeout | null = null;
  let released = false;

  onPausedChange(paused => {
    if (timer) clearInterval(timer);
    timer = null;
    if (paused) {
      timer = setInterval(() => {
        if (!releaseIfQuiet(quietMs)) return;
        released = true;
        log('[kokoro] model unloaded while the programme is paused');
      }, checkMs);
      timer.unref();
      return;
    }
    if (!released) return;
    released = false;
    log('[kokoro] programme resumed, loading the model again');
    void warm();
  });
}
