import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { gaNoCookiesScript } from './gaNoCookies';

const OFF = 'ga-disable-G-TEST';

/** A page whose Document.prototype.cookie is a small jar: name=value, with expiry. */
function page(jar: Record<string, string>, { broken = false } = {}) {
  const writes: string[] = [];
  class Document {}
  if (!broken) {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: () => Object.entries(jar).map(([n, v]) => `${n}=${v}`).join('; '),
      set: (c: string) => {
        writes.push(c);
        const [pair = ''] = c.split(';');
        const at = pair.indexOf('=');
        if (/expires=Thu, 01 Jan 1970/.test(c)) delete jar[pair.slice(0, at)];
        else jar[pair.slice(0, at)] = pair.slice(at + 1);
      },
    });
  }
  const document = new Document() as { cookie: string };
  const window: Record<string, unknown> = {};
  vm.runInNewContext(gaNoCookiesScript('G-TEST'), { window, document, Document, location: { hostname: 'www.example.com' } });
  return { document, window, jar, writes };
}

test('a GA cookie reads back but never reaches the browser', () => {
  const { document, jar, window } = page({});
  document.cookie = '_ga=GA1.1.1.2; path=/; expires=Fri, 01 Jan 2100 00:00:00 GMT';
  document.cookie = '_ga_ABC=GS2.1.s1=x; path=/; max-age=60';
  assert.equal(document.cookie, '_ga=GA1.1.1.2; _ga_ABC=GS2.1.s1=x');
  assert.deepEqual(jar, {});
  assert.equal(window[OFF], false);
});

test('expiring a GA cookie forgets it', () => {
  const { document } = page({});
  document.cookie = '_ga=1; path=/';
  document.cookie = '_ga=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  document.cookie = '_gid=1';
  document.cookie = '_gid=; max-age=0';
  assert.equal(document.cookie, '');
});

test('every other cookie passes through untouched', () => {
  const { document, jar } = page({ theme: 'dark' });
  document.cookie = '_gallery=1; path=/';
  document.cookie = 'sid=a=b; path=/';
  assert.deepEqual(jar, { theme: 'dark', _gallery: '1', sid: 'a=b' });
  assert.equal(document.cookie, 'theme=dark; _gallery=1; sid=a=b');
});

test('GA cookies from an earlier visit are deleted, on the host and its parents', () => {
  const { jar, writes } = page({ _ga: 'old', _ga_ABC: 'old', theme: 'dark' });
  assert.deepEqual(jar, { theme: 'dark' });
  assert.ok(writes.some(w => w.startsWith('_ga=;') && w.endsWith('domain=example.com')));
});

test('if the cookies cannot be caught, GA stays switched off', () => {
  assert.equal(page({}, { broken: true }).window[OFF], true);
});

test('the measurement id cannot close the script tag', () => {
  assert.ok(!gaNoCookiesScript('</script><script>x').includes('</script>'));
});
