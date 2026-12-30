# Web dependency updates

Use stable releases and preserve peer compatibility. Next.js, its third-party
integrations, and its ESLint config should move together. The controller and web
must declare and resolve the same Zod version because they share form schemas.

The October 2026 update retains these compatibility limits:

| Package | Limit | Reason |
| --- | --- | --- |
| ESLint | 9.39.5 | `eslint-plugin-react` does not support ESLint 10. Next's lint config also depends on that plugin. |
| TypeScript | 6.0.3 | `typescript-eslint` requires TypeScript below 6.1. The web's query audit also uses the TypeScript compiler API. |
| Node types | 24.x | The standalone web image runs Node 24. |
| js-yaml | 4.3.2 | Gray Matter binds the legacy `safeLoad` and `safeDump` exports during import. Version 4 retains those exports; the news loader explicitly uses the supported `load` API. |

The package overrides patch nested dependencies whose callers have not updated
their declared ranges:

- Gray Matter uses the direct js-yaml dependency, removing its old parser and
  the vulnerable `sprintf-js` dependency. The news tests render every committed
  dispatch and check unquoted dates and Markdown tables.
- ANSI to React uses Linkify It 6.1. Terminal text, ANSI colors, and clickable
  URLs were checked with React's server renderer.
- The math and diagram renderers use KaTeX 0.19. Equation rendering was checked
  through its real `renderToString` API.

`svg-dotted-map` was renamed to `piri`. The station map now uses that maintained
package and retains its existing marker metadata. Piri's land boundary calculation
produces 3,447 dots at the configured density, compared with the old package's
3,454 dots.

The November 2026 security update (#2387) moves Next.js, `@next/third-parties`
and `eslint-config-next` to 16.4.6 for seven moderate Next advisories, and Zod
to 4.6.7 in both the web and the controller (GHSA-mrhx-c7xc-m3w5). Refreshing
the lockfiles also picks up patched transitive releases, including `undici`
7.30.2 and `dompurify` 3.4.18. After this update, `npm audit` reports no
vulnerabilities in either package, dev dependencies included. That clears the
`braces` entry ([GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm))
from Next's ESLint tooling that the previous update left in place. If an audit
ever proposes downgrading `eslint-config-next` to clear an advisory, keep it
aligned with Next and wait for an upstream release instead.

The December 2026 update moves the web and the controller to the newest releases
inside their current majors, Next.js and its two companions to 16.5.3 together,
and refreshes the lockfiles to clear `npm audit` in both. It leaves these for
their own changes: the AI SDK packages, whose DeepSeek provider now sends Medium
reasoning as `low` where it sent `high`; the next majors of `motion`,
`wavesurfer.js`, `@streamdown/mermaid`, `@hookform/resolvers`, `better-sqlite3`
and `helmet`; `three`; and the controller's `liqe`, held at 3.8.7 because 3.8.12
reads some regexes and quoted ranges differently in Library searches and changes
the types `music/search-query.ts` compiles from.

`tui` (vercel-labs/tui) is pinned exactly, because it is an experimental 0.x
release, and the TTY skin uses it off its documented path. It is a terminal
library that declares Node 24 and imports `node:fs` from its one entry.
The AIO image (`docker/Dockerfile.aio`) still builds the web on Node 22, where
`npm ci` only warns about that engine: tui is bundled there and never run,
so the build holds. An upgrade that starts using Node 24 at import or build
time breaks the AIO build, so build that image too before taking one.
The skin runs only its headless `createTestApp` in the browser
(`components/skins/tty/term/tuiScreen.ts`), and `next.config.js` aliases
`node:fs` to an empty module for the browser alone. Its exports carry only an
`import` condition, which tsx's CommonJS tests can't resolve, so the test runner
reads `tsconfig.test.json` and maps `tui` to its ESM file. Before upgrading it,
run `npm test -- skins/tty`. `tuiScreen.test.ts` pins the cell and colour
encoding the skin reads from tui's internals. Then look at the skin in a browser.

`@winkfold/avatars` is pinned exactly: it is a new, single-author package, and
the persona editor's Generate button rasterises its SVG to a stored WebP
(`components/admin/personas/helpers.ts` `generateWinkfoldAvatar`), so a new
release can change the face a name draws. It is loaded with a dynamic import
on the first press, because `core` carries every pack's artwork. Before
upgrading it, run `npm test -- winkfold-avatar`, which checks each offered pack
still draws a still, self-contained SVG, then press Generate in a browser.

Run `npm run lint`, `npm test`, and `npm run build` after dependency changes.
For Zod changes, run the controller's checks and regenerate the schema mirror too.

`@ui-sdk/core` and `@ui-sdk/react` are pinned exactly (0.1.0-beta.13): they are a
beta, and the vendored Liquid Glass controls (`components/liquid-glass/README.md`)
take their behaviour (keyboard, focus, ARIA) from that exact release. Move them
only together with a re-vendor of those files, to the versions the library's own
`package.json` names, then look at the Glass skin with and without `?lite=1`.
They serve the glass button and range slider (and the button group, vendored but unused since the Glass skin was rebuilt), and
the skins' dials: `components/skins/dial.ts`, `useDial.ts` and `RepeatButton.tsx` use core's number helpers, `bindDrag` and
`bindRepeat`, some of them marked experimental. After moving the pin, run `npm test -- skins/dial`, then drag, scroll and
key a knob in a browser. The admin forms stay on Radix.
