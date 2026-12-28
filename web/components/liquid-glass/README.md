# Liquid Glass (vendored)

Glass controls drawn in WebGL2, from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)
at `eb79ea7` (2026-12-16), MIT (`LICENSE`). Only the files SUB/WAVE uses are here; the library's
`index.ts` re-exports every component, so it is left out and callers import each file by path.

| File | Used by |
| --- | --- |
| `glass-layer.tsx`, used directly | Glass skin lens and dock, the admin rail's tuning-dial loupe (`components/admin/StationSwitcher.tsx`), the grip on the Mixing Desk's playhead (`mixing-desk/PlayheadGrip.tsx`), the top bar's on-air bead (`AdminShell.tsx`) |
| `glass-button.tsx` | Glass skin request |
| `glass-button-group.tsx` (+ `glass-popup.tsx`) | nothing now: the Glass skin's dock is its own host, since the group takes no `backdrop` |
| `controls/RangeSlider.tsx` (+ `controls/**`, `glass-counter.tsx`) | Glass skin volume |
| `glass-badge.tsx` | Glass skin on-air badge |
| `glass-slide-to-confirm.tsx` | `V3AlertDialog`'s `slideToConfirm` (on-air confirms) |
| `glass-lens.tsx` | the admin segmented control (`Seg` in `components/admin/ui.tsx`) |
| `engine.ts`, `glass-layer.tsx`, `dom-snapshot.ts` | everything above |

## Rules

- **Kept verbatim.** The look rests on the engine's and shaders' exact constants, so change nothing
  but the first line of each file: `// @ts-nocheck`, because the web's tsconfig is stricter
  (`noUncheckedIndexedAccess`) than the library's. The folder is out of ESLint for the same reason.
- **Customise through props and classes only** (`className`, `bg-*`, `text-*`, `material`, `tint`).
  Colours come from the theme tokens: tinted glass takes the element's `bg-[var(--accent)]`, and
  `RangeSlider`, which draws its fill in WebGL, takes an `rgb()` read through `lib/theme-rgb.ts`.
- **Lite mode is ours to honour.** The engine knows reduced motion (its springs stand still) and a
  missing WebGL2 (the plain CSS look), but not `html.lite`, nor WebGL2 drawn by the processor with
  no GPU behind it. A caller renders plain controls in both through `hooks/useGlassOn.ts`.
- **`glass-badge` never rests.** Its words run for as long as it is on screen, and the engine draws
  every frame while they do, so the Glass skin shows it only while the station is playing.
- **Clear glass needs something behind it.** It repaints the DOM behind it: background colours,
  linear and radial gradients, `<img>`, text, inline SVG. It does not see shadows,
  `::before`/`::after`, conic gradients, masks or CSS filters. Over a flat panel, use tinted glass.
- **Inside the player, clear glass names its backdrop.** `PlayerShell` is a pinned (`fixed`) box,
  and the engine pictures pinned boxes apart from the page, so glass rooted at the page (the
  default) comes back blank there. Pass `backdrop` a selector for the skin's own box
  (`[data-glass-room]` in the Glass skin).
- **It does not look into a shadow root** (WaveSurfer's waveforms). Copy the strip under the glass into
  a canvas and name that as the `backdrop`. Never lay it over a waveform someone has to read: the Mixing
  Desk's playhead was a lens once, and it hid what was under "now".
- **A theme switch needs `hooks/useGlassRemeasure.ts`**, or the glass keeps the old theme's colours.
- **`live` is for glass over moving content only.** It retakes the picture every frame, so the
  Glass skin's lens asks for it only while its type drifts: playing, motion allowed.
- **`@ui-sdk/core` and `@ui-sdk/react` are pinned exactly** to the beta the library was built on
  (`DEPENDENCIES.md`). `glass-slide-to-confirm`, `glass-lens` and `glass-badge` need neither.

## Updating

Copy the same files from a newer commit, put the `@ts-nocheck` line back at the top of each, move
the commit above, and move `@ui-sdk/*` to the versions in that commit's `package.json`. Then look
at the Glass skin and the admin confirm in a browser, with and without `?lite=1`.
