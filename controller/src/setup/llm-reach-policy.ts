// Why the station could not reach an LLM server the operator pointed it at,
// in words they can act on. The AI SDK surfaces a refused or dropped
// connection as undici's bare "fetch failed", which the setup wizard used to
// show as is, and which says nothing about the two usual causes on a Docker
// install: `localhost` names the controller's own container, not the
// computer Ollama runs on, and a host firewall (ufw on Linux) drops
// connections from Docker's networks to the host, so the request to
// host.docker.internal times out though Ollama is up.
//
// Pure: the route passes the error and the URL it called. Null when the error
// is not a connection failure (a 401, a missing model), which the provider's
// own message already explains.

const MAX_CAUSE_DEPTH = 5;

/** The first network error code on the error or its causes (the SDK wraps
 * undici's TypeError, which wraps the socket error that carries the code). A
 * call with retries left (Settings' probe) ends in the SDK's RetryError, which
 * keeps the last attempt's error in `lastError`, not `cause`, so that link is
 * followed too. */
export function connectionCode(err: unknown): string | null {
  let e = err as { code?: unknown; cause?: unknown; lastError?: unknown } | null | undefined;
  for (let i = 0; e && i < MAX_CAUSE_DEPTH; i++) {
    if (typeof e.code === 'string' && /^(E[A-Z]+|UND_ERR_[A-Z_]+)$/.test(e.code)) return e.code;
    e = (e.cause ?? e.lastError) as typeof e;
  }
  return null;
}

function hostOf(url: string): { host: string; port: string } | null {
  try {
    const u = new URL(url);
    return { host: u.hostname, port: u.port || (u.protocol === 'https:' ? '443' : '80') };
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/** One or two sentences saying why `url` did not answer, or null when `err`
 * is not a failed connection. `name` is what the server is ("Ollama"). */
export function unreachableLlmHint(err: unknown, url: string, name = 'the server'): string | null {
  const code = connectionCode(err);
  if (!code) return null;
  const at = hostOf(url);
  if (!at) return null;
  const where = `${name} at ${url}`;

  if (LOOPBACK.has(at.host)) {
    return `Can't reach ${where}. Inside the station's container, ${at.host} is the container itself, not this computer: ` +
      `for a server on this computer use http://host.docker.internal:${at.port}.`;
  }
  const onHost = at.host === 'host.docker.internal';
  switch (code) {
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'ETIMEDOUT':
      return onHost
        ? `Can't reach ${where}: the connection timed out. ${name} may be running, but this computer's firewall is dropping ` +
          `connections from Docker. With ufw on Linux, allow the station's Docker network to reach port ${at.port}. ` +
          `Docker's networks are in 172.16.0.0/12 unless it was set up otherwise, so usually: ` +
          `sudo ufw allow proto tcp from 172.16.0.0/12 to any port ${at.port} ` +
          `(if \`docker network inspect\` shows another subnet, such as 192.168.x.x or 10.x.x.x, use that one).`
        : `Can't reach ${where}: the connection timed out. Check the address, and that a firewall lets the station through.`;
    case 'ECONNREFUSED':
      return onHost
        ? `Nothing answered ${where}. Start ${name} on this computer, and have it listen beyond 127.0.0.1 ` +
          `(for Ollama, OLLAMA_HOST=0.0.0.0), or the station's container can't reach it.`
        : `Nothing answered ${where}: is it running, on that port?`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `No address found for ${at.host}, so ${name} can't be reached at ${url}. Check the name.`;
    default:
      return `Can't reach ${where} (${code}).`;
  }
}
