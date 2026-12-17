import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';
import betterTailwindcss from 'eslint-plugin-better-tailwindcss';
import reactPlugin from 'eslint-plugin-react';

// Routes that compile through Satori (`next/og` ImageResponse). Satori only
// resolves inline JSX `style={…}` — Tailwind class strings are dropped —
// so these files are exempt from no-inline-style and Tailwind class rules.
// (Scoped to .ts/.tsx because the strict rules below only apply there.)
const OG_ROUTE_FILES = [
  'app/og/**/*.{ts,tsx}',
  'app/icon.{ts,tsx}',
  'app/apple-icon.{ts,tsx}',
  'app/icons/**/*.{ts,tsx}',
  'app/screenshots/**/*.{ts,tsx}',
];

export default defineConfig([
  ...nextVitals,
  ...tseslint.configs.recommended,
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'node_modules/**',
    'next-env.d.ts',
    'public/sw.js',
    'components/skins/sxntax/lyrics/vendor/**',
  ]),

  // Strict styling rules — scoped to TypeScript files only so PR1 lands with
  // zero behaviour change on the existing .js/.jsx surface. Each file rename
  // .jsx → .tsx in PR3+ immediately pulls that file under the strict rules,
  // which is the forcing function for finishing the Tailwind migration.
  //
  // eslint-plugin-better-tailwindcss is v4-aware: it reads the `@theme` block
  // in app/globals.css (via `entryPoint`) to know which class names resolve.
  // `no-unknown-classes` is the v4 equivalent of "no-custom-classname" and
  // enforces "no hardcoded colours/spacings in JSX" from issue #50.
  {
    files: ['app/**/*.{ts,tsx}', 'components/**/*.{ts,tsx}'],
    plugins: {
      'better-tailwindcss': betterTailwindcss,
    },
    settings: {
      'better-tailwindcss': {
        entryPoint: 'app/globals.css',
      },
    },
    rules: {
      'better-tailwindcss/no-unknown-classes': [
        'error',
        {
          // .v3-*, .bs-* (broadsheet) and .admin-* are component classes
          // defined in app/globals.css that haven't been promoted to
          // @theme/@layer yet. The Track-2 migration deletes them; until
          // then, ignored so file renames don't trip on legacy CSS.
          //
          // The trailing bare names (eyebrow, card, metric, …) are admin-
          // scoped descendant selectors under `.admin-root .X` in globals.css.
          // Same legacy-CSS deal as the prefixes above, just unprefixed for
          // historical reasons. Listed explicitly to keep the lint strict
          // outside this allow-list.
          ignore: [
            '^v3-',
            // .fz-* — the console-deck footer's hardware-part classes
            // (TransportBar), defined in app/globals.css. Same legacy-CSS deal
            // as the other prefixes: component CSS not yet promoted to @theme.
            '^fz-',
            '^bs-',
            '^broadsheet-',
            '^admin-',
            '^sw-',
            '^player-',
            // .lib-* — redesigned /admin/library component classes in
            // app/globals.css (.admin-root .lib-*). Same legacy-CSS deal.
            '^lib-',
            // .hs-* — the /admin/dash StationHeader status strip instruments
            // (.admin-root .hs-*), ported from a Claude Design prototype.
            // Bespoke gauge/bar/lamp CSS in app/globals.css.
            '^hs-',
            // .seg-* — the /admin/dash DJ-segment cart-machine fire pads
            // (.admin-root .seg-*). Bespoke LED/sweep CSS in app/globals.css.
            '^seg-',
            '^is-firing$',
            // admin-scoped descendant classes from globals.css
            '^eyebrow$',
            '^caption$',
            '^mono-num$',
            '^card$',
            '^card-head$',
            '^card-body$',
            '^title$',
            '^sub$',
            '^right$',
            '^metric$',
            '^wave$',
            '^kv$',
            '^k$',
            '^field$',
            '^field-hint$',
            '^rule-label$',
            '^term$',
            '^term-crt$',
            '^log$',
            '^msg$',
            '^t$',
            '^idx$',
            '^dur$',
            '^artist$',
            '^track-row$',
            '^live-dot$',
            '^shell-header$',
            '^shell-body$',
            '^shell-nav$',
            '^sign-out$',
            '^wordmark$',
            '^crumb$',
            '^nav-section$',
            '^nav-section-label$',
            '^nav-item$',
            '^nav-support$',
            '^nav-ext$',
            '^nav-icon$',
            '^nav-label$',
            '^nav-foot$',
            '^nav-foot-version$',
            '^pill$',
            '^paper$',
            '^danger$',
            '^muted$',
            '^loose$',
            '^tight$',
            '^stack-mobile$',
            '^n$',
            '^l$',
            '^accent$',
            '^active$',
            // .is-spotlight — accent-rail card modifier (.admin-root
            // .card.is-spotlight) used by DJ Doc's verdict card.
            '^is-spotlight$',
            // .is-flat — flat-section card modifier (.admin-root .card.is-flat)
            // used inside EditorDialog so sections read as divider-separated.
            '^is-flat$',
            '^strip-mobile$',
            // bare state / descendant classes used with .lib-* parents
            '^on$',
            '^box$',
            '^flash$',
            '^indet$',
            '^pct$',
            '^h-tags$',
            '^h-album$',
          ],
        },
      ],
      'better-tailwindcss/enforce-consistent-class-order': 'error',
      'better-tailwindcss/no-duplicate-classes': 'error',
      'better-tailwindcss/no-conflicting-classes': 'error',
    },
  },

  // No inline styles in TS sources — Tailwind utilities only. Issue #50.
  {
    files: ['app/**/*.{ts,tsx}', 'components/**/*.{ts,tsx}'],
    plugins: { react: reactPlugin },
    rules: {
      'react/forbid-dom-props': [
        'error',
        {
          forbid: [
            {
              propName: 'style',
              message:
                'Inline styles are forbidden — use Tailwind utilities or `cn()` (see issue #50). next/og routes are exempt via override.',
            },
          ],
        },
      ],
    },
  },

  // Exemptions for next/og ImageResponse routes — Satori needs inline styles
  // and can't resolve Tailwind classes, so disable the relevant rules here.
  {
    files: OG_ROUTE_FILES,
    rules: {
      'react/forbid-dom-props': 'off',
      'better-tailwindcss/no-unknown-classes': 'off',
      'better-tailwindcss/enforce-consistent-class-order': 'off',
      'better-tailwindcss/no-duplicate-classes': 'off',
      'better-tailwindcss/no-conflicting-classes': 'off',
    },
  },

  // Exemption for the global error boundary. app/global-error.tsx REPLACES the
  // root layout when it renders, so globals.css — which the root layout imports
  // — is not loaded. It therefore has to ship its own self-contained stylesheet
  // and its own ge-* class names, which by design exist nowhere else. Adding
  // them to globals.css to satisfy the linter would be dead CSS in the one file
  // that can never reach them.
  {
    files: ['app/global-error.tsx'],
    rules: {
      'better-tailwindcss/no-unknown-classes': 'off',
      'better-tailwindcss/enforce-consistent-class-order': 'off',
    },
  },

  // Exemptions for the Library Observatory — a full-bleed data-art view ported
  // from a Claude Design prototype (web/app/observatory + components/
  // observatory). Its styling is intrinsically dynamic: SVG node positions,
  // data-driven bar widths, the ink→vermilion heat ramp and per-cell embedding
  // opacities are computed at runtime and can't be expressed as static Tailwind
  // utilities. Its bespoke component classes (obs-*, cmap-*, dossier-*, …) live
  // in app/globals.css under `.observatory-root`, same legacy-CSS deal as the
  // bs-*/admin-*/lib-* surfaces in the allow-list above. Same exemption shape
  // as the next/og routes.
  {
    files: ['app/observatory/**/*.{ts,tsx}', 'components/observatory/**/*.{ts,tsx}'],
    rules: {
      'react/forbid-dom-props': 'off',
      'better-tailwindcss/no-unknown-classes': 'off',
      'better-tailwindcss/enforce-consistent-class-order': 'off',
      'better-tailwindcss/no-duplicate-classes': 'off',
      'better-tailwindcss/no-conflicting-classes': 'off',
    },
  },

  // Exemption for the Booth Sprite — a pure-CSS mascot ported from a Claude
  // Design prototype (docs/Booth-Sprite.html). Every span's geometry is computed
  // per-mood and per-size (face/antenna dimensions, tilt, scale) over the theme
  // tokens, so it's intrinsically inline-styled and can't be static Tailwind
  // utilities — same dynamic-styling deal as the Observatory above.
  //
  // ModelCombobox is also here: its dropdown is portalled to <body> and
  // absolutely positioned from a runtime getBoundingClientRect (top/left/width),
  // so the position style is intrinsically dynamic. It was previously inline in
  // SettingsPanel (already exempt) before being extracted for reuse.
  {
    files: ['components/BoothBuddy.tsx', 'components/admin/SettingsPanel.tsx', 'components/admin/llm/ModelCombobox.tsx'],
    rules: {
      'react/forbid-dom-props': 'off',
    },
  },

  // Exemption for the Skill Edit Card — the /admin/skills "segment sheet" modal,
  // a faithful port of a Claude Design prototype (claude.ai/design "Skill Edit
  // Card"). Its styling is intrinsically state-driven: per-chip on/off fills,
  // active-preset inversion, the on-air toggle thumb transform, status colours
  // and the body dim are all computed from the form's live state over the theme
  // tokens — the same dynamic-styling deal as the Observatory / Booth Sprite
  // ports above. Its keyframes + pseudo-elements live in app/globals.css under
  // `.sw-seg`.
  {
    files: ['components/admin/skills/SkillEditModal.tsx'],
    rules: {
      'react/forbid-dom-props': 'off',
    },
  },

  // Exemption for vendored AI Elements components (Vercel's shadcn-style
  // registry, `npx ai-elements add …`). Kept close to upstream so future
  // re-pulls diff cleanly. Inline styles there are intrinsically dynamic
  // (shiki token colours, media-chrome theming vars, shimmer gradient
  // spread); is-user/is-assistant/not-prose are upstream group-marker
  // classes; shimmer's motion-component factory is module-cached, which
  // the static-components rule can't see.
  {
    files: ['components/ai-elements/**/*.{ts,tsx}'],
    rules: {
      'react/forbid-dom-props': 'off',
      'better-tailwindcss/no-unknown-classes': 'off',
      'react-hooks/static-components': 'off',
    },
  },

  {
    rules: {
      // Prose noise — JSX renders apostrophes/quotes fine.
      'react/no-unescaped-entities': 'off',
      // Two simple <img> sites (cover proxy, screenshot helper). next/image
      // would need explicit dimensions + images.remotePatterns config for the
      // controller proxy — not worth it at this scale.
      '@next/next/no-img-element': 'off',
      // Standard Tailwind config pattern (export default object literal).
      'import/no-anonymous-default-export': [
        'error',
        {
          allowObject: true,
          allowArray: true,
        },
      ],
      // React 19 lints below flag the canonical SSR-safe hydration pattern
      // (read localStorage / matchMedia / Date.now on mount, then setState).
      // Moving these to useState(init) breaks SSR; useSyncExternalStore is
      // overkill for one-shot init. Leaving off project-wide.
      'react-hooks/set-state-in-effect': 'off',
      // useKeyboardShortcuts mutates handlersRef.current during render so the
      // window listener binds once and survives PlayerApp's per-second
      // re-renders (see hook header comment). Moving into useEffect creates a
      // stale-on-first-render window.
      'react-hooks/refs': 'off',
      // typescript-eslint defaults — relaxed for the JS-majority transition
      // window. PR3+ will rename .js→.ts and these get tightened.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
]);
