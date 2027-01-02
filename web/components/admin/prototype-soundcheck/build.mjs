// PROTOTYPE. Bundles the Soundcheck into one folder you can open or publish.
//   node web/components/admin/prototype-soundcheck/build.mjs <out-dir> [node_modules]
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const out = resolve(process.argv[2]);
const mods = resolve(process.argv[3] ?? join(web, 'node_modules'));
if (process.env.NODE_PATH !== mods) { // Tailwind reads it once, at load
  const { spawnSync } = await import('node:child_process');
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_PATH: mods, NODE_ENV: 'production' } }).status ?? 1);
}
const need = createRequire(join(mods, 'x.js'));
mkdirSync(out, { recursive: true });
await need('esbuild').build({
  entryPoints: [join(here, 'main.tsx')], bundle: true, outfile: join(out, 'app.js'), nodePaths: [mods], jsx: 'automatic',
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } }, alias: { '@': web }, define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  target: 'es2022', charset: 'utf8', logLevel: 'info', minifySyntax: true,
});
const css = `@import '${web}/app/globals.css' source(none);\n@source '${here}';\n@source '${web}/components/booth-buddy';\n@source '${web}/components/admin/DoctorRig.tsx';\n@source '${web}/components/onboarding/ChoiceCards.tsx';\n@source '${web}/components/ui/button.tsx';\n`;
const done = await need('postcss')([need('@tailwindcss/postcss')({ base: here, optimize: { minify: true } })]).process(css, { from: join(here, 'in.css') });
writeFileSync(join(out, 'theme.css'), done.css);
writeFileSync(join(out, 'index.html'), readFileSync(join(here, 'index.html')));
cpSync(join(here, 'audio'), join(out, 'audio'), { recursive: true });
console.log('built', out, Math.round(done.css.length / 1024), 'KB css');
