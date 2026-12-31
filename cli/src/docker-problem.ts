// Why docker can't answer, in words. detectCompose() reports "down" both for a
// stopped stack and for a docker it couldn't ask, so every command that finds
// the stack down asks here before it says so.

import { dockerState } from './docker.ts';
import { err, muted, pc } from './ui.ts';

export function dockerProblem(): { problem: string; fix: string[] } | null {
  switch (dockerState()) {
    case 'ok':
      return null;
    case 'missing':
      return {
        problem: 'docker is not installed, or not on PATH.',
        fix: ['Install it (https://docs.docker.com/get-docker/), then try again.'],
      };
    case 'permission-denied':
      // A user not in the `docker` group gets EACCES on docker.sock (#156).
      return {
        problem: 'can\'t talk to docker.sock — your user isn\'t in the docker group.',
        fix: [
          `Fix it once with: ${pc.bold('sudo usermod -aG docker $USER')}`,
          'then log out and back in, or run `newgrp docker` in this shell, and try again.',
        ],
      };
    case 'unavailable':
      return {
        problem: 'the docker daemon is not answering.',
        fix: ['Start Docker Desktop / dockerd, then try again.'],
      };
  }
}

// Prints the problem and returns true when there is one.
export function reportDockerProblem(): boolean {
  const d = dockerProblem();
  if (!d) return false;
  err(d.problem);
  for (const line of d.fix) muted(line);
  return true;
}
