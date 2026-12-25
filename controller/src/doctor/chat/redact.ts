// The last thing every tool result passes before a model reads it. The tools
// already choose their fields one by one; this is for the text inside them. A
// booth line or an error message can quote a URL, and a Navidrome stream URL
// carries a login (u, t and s, or p).

const QUERY_SECRET = /([?&](?:t|s|p|u|token|auth|password|pass|key|api_?key|apikey|secret|sig|signature)=)[^&\s"'<>)\]}]+/gi;
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi;
const HEADER_SECRET = /\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}/gi;
const KEY_SHAPED = /\b(?:sk|pk|rk|gsk|swt|xai|AIza)[-_A-Za-z0-9]{16,}/g;

export function redactText(text: string): string {
  return text
    .replace(QUERY_SECRET, '$1[hidden]')
    .replace(URL_LOGIN, '$1[hidden]@')
    .replace(HEADER_SECRET, '$1 [hidden]')
    .replace(KEY_SHAPED, '[hidden]');
}

/** Every string inside a value, keys left alone. */
export function redact<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map((v) => redact(v)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)])) as T;
  }
  return value;
}
