// Writes the skyline's layers (lib/skyline-draw.ts) to public/art. Run it after
// changing the drawing: `npm run gen:skyline`. skyline-draw.test.ts checks the
// committed files against the module.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skylineFiles } from '../lib/skyline-draw';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'art');
mkdirSync(out, { recursive: true });
for (const [name, text] of Object.entries(skylineFiles())) {
  writeFileSync(join(out, `skyline-${name}.svg`), text);
  console.log(`skyline-${name}.svg ${(text.length / 1024).toFixed(0)} KB`);
}
