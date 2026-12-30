/** The Basic credential the console sends and stores. The controller decodes it
 *  as UTF-8, so the bytes are encoded that way first: `btoa` alone throws on
 *  anything past Latin-1, and turns an `é` into a byte that never matches. */
export function basicToken(user: string, pass: string): string {
  let bytes = '';
  for (const b of new TextEncoder().encode(`${user}:${pass}`)) bytes += String.fromCharCode(b);
  return btoa(bytes);
}
