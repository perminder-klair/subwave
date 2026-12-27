// Offline, one-skill-at-a-time update. The runtime tool and every frontmatter
// field remain untouched; an exclusive sibling backup protects the old brief.
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { replaceShowEditorial, SHOW_EDITORIALS } from '../src/skills/show-editorials.js';

const [stateDir, slug, ...flags] = process.argv.slice(2);
if (!stateDir || !isAbsolute(stateDir) || !slug || !Object.hasOwn(SHOW_EDITORIALS, slug)
    || flags.some(flag => flag !== '--apply' && flag !== '--offline')
    || (flags.includes('--apply') && !flags.includes('--offline'))) {
  throw new Error('Usage: tsx scripts/update-show-editorial.ts <absolute-state-dir> <skill-slug> [--apply --offline]');
}
const root = await realpath(stateDir);
const skills = await realpath(join(root, 'skills'));
const dir = await realpath(join(skills, slug));
if (skills !== resolve(root, 'skills') || dir !== resolve(skills, slug)) throw new Error('Symlinked skill paths are not supported');
const path = join(dir, 'SKILL.md');
if (!(await lstat(path)).isFile()) throw new Error('SKILL.md must be a regular file');
const original = await readFile(path, 'utf8');
const updated = replaceShowEditorial(slug, original);
if (!flags.includes('--apply')) {
  console.log(`Preview for ${slug} (frontmatter and tool.mjs unchanged):\n\n${updated}`);
} else if (original === updated) {
  console.log(`${slug}: already updated`);
} else {
  const backup = `${path}.before-show-editorial`;
  const temp = `${path}.show-editorial-tmp`;
  await writeFile(backup, original, { flag: 'wx' });
  let staged = false;
  try {
    await writeFile(temp, updated, { flag: 'wx' });
    staged = true;
    if (await readFile(path, 'utf8') !== original) throw new Error('SKILL.md changed since it was read; update aborted');
    await rename(temp, path);
    staged = false;
  } finally {
    if (staged) await unlink(temp);
  }
  console.log(`${slug}: updated; backup: ${backup}`);
}
