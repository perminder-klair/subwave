// Whether a WebGL context is drawn by the processor, with no GPU behind it.
//
// `failIfMajorPerformanceCaveat` is meant to refuse such a context, but Chrome
// hands out a SwiftShader one with it set (seen in 148 and 159), so the
// renderer's own name is what tells. A name nobody can read counts as a GPU.

/** The software renderers by name: Chrome's, Mesa's two, Windows' and Apple's. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|microsoft basic render|software renderer/i;

export function isSoftwareRenderer(name: unknown): boolean {
  return typeof name === 'string' && SOFTWARE.test(name);
}

export function isSoftwareGl(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  // Firefox gives the name under RENDERER; Chrome keeps it to the extension.
  return isSoftwareRenderer(info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    || isSoftwareRenderer(gl.getParameter(gl.RENDERER));
}
