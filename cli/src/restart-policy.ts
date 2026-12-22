// What `subwave restart <service>` does to one service. Pure, so the table is
// pinned by a test.
//
//   build     rebuild the image, then recreate: the only thing that puts a
//             source edit on air where the image COPYs its source
//   recreate  a new container from the image already here: re-reads .env, which
//             a plain restart never does
//   restart   the same container again
//
// In prod a plain restart is never right: a clone would rerun the old code, and
// either install would keep the old .env. In dev the source is bind-mounted, so
// a rebuild only costs time; the controller is still recreated, because .env is
// where its settings come from.

import { isProdEnv, type ComposeEnv } from './compose.ts';

export type RestartAction = 'build' | 'recreate' | 'restart';

// Images that carry this repo's source (docker/Dockerfile.*, web/Dockerfile).
// analyzer and tts-heavy have a Dockerfile too, but building one takes a
// multi-GB torch install, so that stays behind an explicit `--build`.
const SOURCE_SERVICES = new Set(['controller', 'broadcast', 'web', 'router', 'caddy']);

export function restartAction(opts: {
  env: ComposeEnv;
  clone: boolean;
  service: string;
  forceBuild?: boolean;
}): RestartAction {
  const { env, clone, service, forceBuild } = opts;
  // A standalone install has no source to build from.
  if (forceBuild) return clone ? 'build' : 'recreate';
  if (isProdEnv(env)) return clone && SOURCE_SERVICES.has(service) ? 'build' : 'recreate';
  return service === 'controller' ? 'recreate' : 'restart';
}

export const RESTART_HINT: Record<RestartAction, string> = {
  build: 'rebuild — the image carries the source',
  recreate: 'recreate — re-reads .env',
  restart: 'restart',
};
