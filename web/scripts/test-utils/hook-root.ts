// Mounts a hook through the real react-dom. `web/` has no DOM test
// environment, and a hook draws nothing, so the container and document here
// are the few members react-dom touches to mount a component that renders null.

import assert from 'node:assert/strict';

const g = globalThis as unknown as Record<string, unknown>;
const noop = () => {};
const doc: Record<string, unknown> = {
  nodeType: 9, nodeName: '#document', activeElement: null, addEventListener: noop, removeEventListener: noop, defaultView: globalThis,
};
const container = () => ({
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: doc, firstChild: null, lastChild: null, childNodes: [], textContent: '',
  addEventListener: noop, removeEventListener: noop,
}) as unknown as HTMLElement;

g.document = doc;
g.window = globalThis;
g.addEventListener ??= noop;
g.removeEventListener ??= noop;
g.HTMLIFrameElement ??= class {};

export const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

export async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await settle(10);
  }
  assert.fail(`timed out waiting for ${what}`);
}

export interface HookRoot<P> {
  render: (props: P) => void;
  unmount: () => Promise<void>;
}

/** Renders `use` with `props` and resolves after its first render. */
export async function mountHook<P>(use: (props: P) => void, props: P): Promise<HookRoot<P>> {
  const { createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  let mounted = false;
  function Probe({ p }: { p: P }) {
    use(p);
    mounted = true;
    return null;
  }
  const root = createRoot(container());
  const render = (p: P) => root.render(createElement(Probe, { p }));
  render(props);
  await until('the first render', () => mounted);
  return {
    render,
    unmount: async () => {
      root.unmount();
      await settle(10);
    },
  };
}
