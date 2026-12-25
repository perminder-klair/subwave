// The last thing every tool result passes before a model reads it. The tools
// already choose their fields one by one; this is for the text inside them. A
// booth line or an error message can quote a URL, and a Navidrome stream URL
// carries a login (u, t and s, or p).

const QUERY_SECRET = /([?&](?:t|s|p|u|token|auth|password|pass|key|api_?key|apikey|secret|sig|signature)=)[^&\s"'<>)\]}]+/gi;
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi;
const AUTH_HEADER = /\b(authorization[\\"']*\s*[:=]\s*[\\"']*(?:bearer|basic)\s+)[^\s\\"',}\])]+/gi;
// Out of its header, only what has a credential's shape. "Basic Instinct" and
// "Bearer of Bad News" are records.
const LOOSE_BEARER = /\b(bearer\s+)[a-z0-9._~+/=-]{16,}/gi;
const LOOSE_BASIC = /\b(basic\s+)([a-z0-9+/]{6,}={0,2})(?![a-z0-9+/=])/gi;
// A provider's prefix and its separator, never the letters alone: a track id is
// 22 random letters and digits, and one in 1,300 starts with sk, pk or rk.
const KEY_SHAPED = /\b(?:(?:sk|pk|rk|gsk|swt|xai)[-_][-_A-Za-z0-9]{16,}|AIza[-_A-Za-z0-9]{30,})/g;

/** Basic credentials are `user:password` in base64. */
const isLogin = (b64: string) => /^[\x20-\x7e]*:[\x20-\x7e]*$/.test(Buffer.from(b64, 'base64').toString('latin1'));

export function redactText(text: string): string {
  return text
    .replace(QUERY_SECRET, '$1[hidden]')
    .replace(URL_LOGIN, '$1[hidden]@')
    .replace(AUTH_HEADER, '$1[hidden]')
    .replace(LOOSE_BEARER, '$1[hidden]')
    .replace(LOOSE_BASIC, (all, scheme: string, b64: string) => (isLogin(b64) ? `${scheme}[hidden]` : all))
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
