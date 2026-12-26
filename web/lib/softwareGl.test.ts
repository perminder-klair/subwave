import test from 'node:test';
import assert from 'node:assert/strict';
import { isSoftwareGl, isSoftwareRenderer } from './softwareGl';

test('software renderers are told by name', () => {
  for (const name of [
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'llvmpipe (LLVM 19.1.0, 256 bits)',
    'softpipe',
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Apple Software Renderer',
  ]) assert.equal(isSoftwareRenderer(name), true, name);
});

test('a GPU, a weak one included, and an unreadable name are not software', () => {
  for (const name of [
    'ANGLE (Intel, Intel(R) HD Graphics 4000 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Radeon R9 200 Series, or similar',
    'Apple GPU',
    'V3D 4.2',
    'WebKit WebGL',
    '',
    null,
  ]) assert.equal(isSoftwareRenderer(name), false, String(name));
});

test('the name is read from the extension, or from RENDERER without it', () => {
  const context = (unmasked: string | null, renderer: string) => ({
    RENDERER: 1,
    getExtension: () => (unmasked === null ? null : { UNMASKED_RENDERER_WEBGL: 2 }),
    getParameter: (key: number) => (key === 2 ? unmasked : renderer),
  }) as unknown as WebGL2RenderingContext;
  assert.equal(isSoftwareGl(context('Google SwiftShader', 'WebKit WebGL')), true);
  assert.equal(isSoftwareGl(context(null, 'llvmpipe, or similar')), true);
  assert.equal(isSoftwareGl(context('Apple GPU', 'WebKit WebGL')), false);
});
