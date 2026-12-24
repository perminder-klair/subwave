import test from 'node:test';
import assert from 'node:assert/strict';
import { basicToken } from './admin-credentials';

test('plain credentials encode as they always have', () => {
  assert.equal(basicToken('admin', 'pa:ss'), btoa('admin:pa:ss'));
});

test('anything past ASCII survives the UTF-8 decode the controller does', () => {
  for (const pass of ['pässwörd', '密码', '🎧radio']) {
    assert.equal(Buffer.from(basicToken('dj', pass), 'base64').toString('utf8'), `dj:${pass}`);
  }
});
