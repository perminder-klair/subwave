import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { replaceShowEditorial, SHOW_EDITORIALS } from '../src/skills/show-editorials.js';

test('six distinct briefs preserve skill metadata and require evidence', () => {
  const slugs = Object.keys(SHOW_EDITORIALS);
  assert.equal(slugs.length, 6);
  assert.equal(new Set(Object.values(SHOW_EDITORIALS)).size, 6);
  const old = '---\nname: original\nrequiresData: false\ncohosts: true\n---\nOld brief.\n';
  for (const slug of slugs) {
    const updated = replaceShowEditorial(slug, old);
    assert.ok(updated.startsWith('---\nname: original\nrequiresData: false\ncohosts: true\n---\n'));
    assert.match(updated, /не выходи в эфир/);
    assert.doesNotMatch(updated, /Old brief/);
  }
  assert.throws(() => replaceShowEditorial('other', old));
  assert.throws(() => replaceShowEditorial(slugs[0], 'No frontmatter'));
});

test('offline update previews, saves a backup, and leaves the tool alone', async () => {
  const dir = createTempDir(join(tmpdir(), 'show-editorial-'));
  try {
    const slug = 'pervy-signal-notes';
    const skill = join(dir, 'skills', slug);
    await mkdir(skill, { recursive: true });
    const original = '---\nname: test\n---\nOld brief.\n';
    await writeFile(join(skill, 'SKILL.md'), original);
    await writeFile(join(skill, 'tool.mjs'), 'original tool');
    const script = resolve('scripts', 'update-show-editorial.ts');
    const invoke = (...flags: string[]) => execFileSync(process.execPath, ['--import', 'tsx', script, dir, slug, ...flags], { encoding: 'utf8' });
    invoke();
    assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), original);
    assert.throws(() => invoke('--apply'));
    invoke('--apply', '--offline');
    assert.equal(await readFile(join(skill, 'SKILL.md.before-show-editorial'), 'utf8'), original);
    assert.equal(await readFile(join(skill, 'tool.mjs'), 'utf8'), 'original tool');
    assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), replaceShowEditorial(slug, original));
    invoke('--apply', '--offline');
    await writeFile(join(skill, 'SKILL.md'), original);
    assert.throws(() => invoke('--apply', '--offline'));
    assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), original);
    assert.equal(await readFile(join(skill, 'SKILL.md.before-show-editorial'), 'utf8'), original);
  } finally {
    await removeTempDir(dir);
  }
});
