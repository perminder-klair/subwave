#!/usr/bin/env node
// Build a SUB/WAVE starter crate from a folder pull.mjs filled.
//
// A crate is one JSON file listing tracks, their licences and where the audio
// is (the format is router/src/sources/crates/crate.ts). This writes that
// file, a folder of flat-named audio and covers ready to upload as the assets
// of one GitHub release, and the crate's credits. It uploads nothing.
//
//   node crate.mjs --in ./jamendo-music --id starter --name "Starter crate" \
//     --repo getsubwave/crates --tag starter-v1
//
// Only CC BY, CC BY-SA and CC0 tracks go in by default: a crate is played by
// stations that may earn money (no NC) and is crossfaded and talked over (no
// ND). --licenses widens it; whoever does answers for it.
//
// The crate file is read back with the router's own reader before it is
// written (router/src/sources/crates/crate.ts), so a track a station would drop
// fails here instead. That import needs `npm --prefix router install` and a
// Node that runs TypeScript (22.18 or newer).

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import NodeID3 from 'node-id3';

const READER = resolve(dirname(fileURLToPath(import.meta.url)), '../../router/src/sources/crates/crate.ts');
let parseCrate;
try {
  ({ parseCrate } = await import(READER));
} catch (err) {
  console.error(`cannot load the router's crate reader (${READER}): ${err.message}\nRun \`npm --prefix router install\` from the repo root, on Node 22.18 or newer.`);
  process.exit(1);
}

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args[a.slice(2)] = next && !next.startsWith('--') ? (i++, next) : true;
}

const usage = 'usage: node crate.mjs --in <pulled folder> --id <crate id> --name <name> --repo <owner/repo> --tag <release tag> [--out ./crate-out] [--description <text>] [--licenses by,by-sa,zero] [--limit N]';
for (const k of ['in', 'id', 'name', 'repo', 'tag']) {
  if (typeof args[k] !== 'string') {
    console.error(`missing --${k}\n${usage}`);
    process.exit(1);
  }
}
if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(args.id)) {
  console.error('--id must be lowercase letters, digits and hyphens, at most 32');
  process.exit(1);
}

const inDir = resolve(args.in);
const outDir = resolve(typeof args.out === 'string' ? args.out : './crate-out');
const assetsDir = join(outDir, args.tag);
const allowed = new Set(String(args.licenses || 'by,by-sa,zero').split(',').map((s) => s.trim()).filter(Boolean));
const limit = Number(args.limit) > 0 ? Number(args.limit) : Infinity;
const assetUrl = (name) => `https://github.com/${args.repo}/releases/download/${encodeURIComponent(args.tag)}/${name}`;
// GitHub's cap on the assets of one release.
const MAX_ASSETS = 1000;

// http://creativecommons.org/licenses/by-sa/3.0/ -> { slug: 'by-sa', name: 'CC BY-SA 3.0' }
function licence(url) {
  const m = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)\/(\d+(?:\.\d+)?)/i.exec(String(url || ''));
  if (!m) return null;
  const slug = m[2].toLowerCase();
  const name = slug === 'zero' ? `CC0 ${m[3]}` : `CC ${slug.toUpperCase()} ${m[3]}`;
  return { slug, name, url: String(url).replace(/^http:/, 'https:') };
}

// A cover is named for what it is, not what its tag claims: the bytes decide,
// and the tag's MIME type only when the bytes are not an image this knows.
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
function imageType(buf, tagMime) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  // node-id3 reports 'image/jpeg', or a bare 'jpeg' from older tags.
  const mime = String(tagMime || '').toLowerCase();
  const full = mime.includes('/') ? mime : `image/${mime}`;
  return IMAGE_EXT[full] ? full : undefined;
}

const mdCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

const manifestPath = join(inDir, '_manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`${manifestPath} not found: --in must be a folder pull.mjs wrote`);
  process.exit(1);
}
const pulled = JSON.parse(await readFile(manifestPath, 'utf8'));
await mkdir(assetsDir, { recursive: true });
// A second run replaces the first: only names this tool writes are removed.
for (const name of await readdir(assetsDir)) {
  if (/^(jam-\d+\.mp3|cover-[0-9a-f]{16}\.(jpg|png|gif|webp))$/.test(name)) await rm(join(assetsDir, name));
}

const tracks = [];
const credits = [];
const covers = new Map(); // sha256 of the image -> asset name
const skipped = { licence: 0, missing: 0, cover: 0 };

for (const e of pulled) {
  if (tracks.length >= limit) break;
  const lic = licence(e.license_ccurl);
  if (!lic || !allowed.has(lic.slug)) {
    skipped.licence++;
    continue;
  }
  // pull.mjs records the path as it was given --out: absolute, or relative to where it ran.
  const file = [e.file, join(inDir, e.file)].map((f) => (isAbsolute(f) ? f : resolve(f))).find((f) => existsSync(f));
  if (!file) {
    skipped.missing++;
    continue;
  }
  const audio = await readFile(file);
  const id3 = NodeID3.read(audio);
  const name = `jam-${e.id}.mp3`;
  await copyFile(file, join(assetsDir, name));

  let cover;
  const image = id3.image && typeof id3.image === 'object' ? id3.image.imageBuffer : undefined;
  const type = image?.length ? imageType(image, id3.image.mime) : undefined;
  if (image?.length && !type) skipped.cover++;
  if (type) {
    const sum = createHash('sha256').update(image).digest('hex');
    cover = covers.get(sum);
    if (!cover) {
      cover = `cover-${sum.slice(0, 16)}.${IMAGE_EXT[type]}`;
      covers.set(sum, cover);
      await writeFile(join(assetsDir, cover), image);
    }
  }

  const year = e.year ?? (/^\d{4}$/.test(id3.year || '') ? Number(id3.year) : undefined);
  const position = e.position ?? (Number(id3.trackNumber) > 0 ? Number(id3.trackNumber) : undefined);
  const genres = (e.genres?.length ? e.genres : id3.genre ? [id3.genre] : []).map((g) => String(g).trim()).filter(Boolean).slice(0, 12);
  const sourceUrl = e.shareurl || `https://www.jamendo.com/track/${e.id}`;
  tracks.push({
    id: `jam-${e.id}`,
    title: e.name,
    artist: e.artist,
    ...(e.album ? { album: e.album } : {}),
    ...(position ? { track: position } : {}),
    ...(year ? { year } : {}),
    ...(genres.length ? { genres } : {}),
    ...(e.duration ? { duration: e.duration } : {}),
    size: audio.length,
    sha256: createHash('sha256').update(audio).digest('hex'),
    url: assetUrl(name),
    ...(cover ? { cover: assetUrl(cover) } : {}),
    license: lic.name,
    licenseUrl: lic.url,
    sourceUrl,
  });
  credits.push(`| [${mdCell(e.name)}](${sourceUrl}) | ${mdCell(e.artist)} | ${mdCell(e.album)} | [${lic.name}](${lic.url}) |`);
}

if (!tracks.length) {
  console.error(`no track made it into the crate (${skipped.licence} outside ${[...allowed].join(', ')}, ${skipped.missing} with no file)`);
  process.exit(1);
}

const crate = {
  schema: 1,
  id: args.id,
  name: args.name,
  ...(typeof args.description === 'string' ? { description: args.description } : {}),
  tracks,
};
// What a station will make of it: any track its reader would drop stops the build.
const crateUrl = `https://raw.githubusercontent.com/getsubwave/community/main/crates/${args.id}.json`;
let read;
try {
  read = parseCrate(JSON.parse(JSON.stringify(crate)), crateUrl, args.id);
} catch (err) {
  console.error(`the crate does not read back: ${err.message}`);
  process.exit(1);
}
if (read.dropped.length || read.tracks.length !== tracks.length) {
  console.error(`a station would drop ${read.dropped.length} track(s) from this crate:\n  ${read.dropped.join('\n  ')}`);
  process.exit(1);
}
await writeFile(join(outDir, `${args.id}.json`), JSON.stringify(crate, null, 2) + '\n');
await writeFile(
  join(outDir, `${args.id}.CREDITS.md`),
  [
    `# ${args.name}: credits`,
    '',
    'Every track is published by its artist under the Creative Commons licence linked beside it. Keep this credit with the music.',
    '',
    '| Track | Artist | Album | Licence |',
    '| --- | --- | --- | --- |',
    ...credits,
    '',
  ].join('\n'),
);

const assets = tracks.length + covers.size;
const bytes = tracks.reduce((n, t) => n + t.size, 0);
console.log(`${tracks.length} tracks, ${covers.size} covers, ${(bytes / 1e9).toFixed(2)} GB -> ${assetsDir}`);
console.log(`skipped: ${skipped.licence} outside ${[...allowed].join(', ')}, ${skipped.missing} with no file${skipped.cover ? `; ${skipped.cover} cover(s) of an unknown image type left out` : ''}`);
if (assets > MAX_ASSETS) console.log(`\n!! ${assets} assets is over GitHub's ${MAX_ASSETS} a release: lower --limit, or split the crate.`);
console.log(`\nNext, by hand:
  1. Listen through ${assetsDir}. To leave a track out, delete its file under ${inDir} and run this again.
  2. gh release create ${args.tag} --repo ${args.repo} --title "${args.name}" --notes-file ${join(outDir, `${args.id}.CREDITS.md`)} ${assetsDir}/*
  3. Copy ${join(outDir, `${args.id}.json`)} and ${args.id}.CREDITS.md into the community repo's crates/ folder and open a PR.`);
