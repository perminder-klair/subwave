import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
type Rgb = [number, number, number];

const directory = new URL('../../../../controller/src/themes/builtin/', import.meta.url);
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, blue] = rgb.map(channel => {
      const s = channel / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function hex(value: string): Rgb {
  assert.match(value, /^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)) as unknown as Rgb;
}
for (const file of readdirSync(directory).filter(file => file.endsWith('.json'))) {
  test(`${file}: dashboard caption ink contrasts with its surface`, () => {
    const { tokens } = JSON.parse(readFileSync(new URL(file, directory), 'utf8')) as { tokens: Record<string, string> };
    assert.ok(contrast(hex(tokens['--ink']!), hex(tokens['--surface']!)) >= 4.5);
  });
}
