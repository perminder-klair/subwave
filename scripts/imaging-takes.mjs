#!/usr/bin/env node
// Audition takes for the bundled imaging (beds, effects, jingles), generated with
// ElevenLabs and laid out on a local page to compare side by side.
//
//   node scripts/imaging-takes.mjs --dry-run      what a run would request
//   node scripts/imaging-takes.mjs                one take of everything
//   node scripts/imaging-takes.mjs --takes 3 --only whoosh,airhorn
//   node scripts/imaging-takes.mjs --voices       voices the key can use
//   node scripts/imaging-takes.mjs --page         rebuild levels, mixes and page only
//
// FOR TESTING ONLY. ElevenLabs' terms restrict redistributing this audio as
// standalone files or a library, so takes are written to scripts/.imaging-takes/
// (gitignored). Picks copied into sounds/ are placeholders: replace them with
// audio we may redistribute before they reach a public branch or an image.
//
// A take already on disk is never requested again, so a stopped run resumes and
// --takes 3 after a first run only adds takes 2 and 3. --force asks again.
// Needs ffmpeg, and ELEVENLABS_API_KEY in the environment or the root .env.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'scripts/.imaging-takes');
const RAW = path.join(OUT, 'raw');
const MANIFEST = path.join(OUT, 'manifest.json');
const API = 'https://api.elevenlabs.io';
const FORMAT = 'output_format=mp3_44100_128';

const MUSIC_MODEL = 'music_v2_5';
const SFX_MODEL = 'eleven_text_to_sound_v3';
const TTS_MODEL = 'eleven_v4';
const DEFAULT_VOICES = ['Brian', 'Jessica']; // deep and calm, bright and friendly

const BED_SEC = 90;
const BED_TAIL = 'Steady level throughout, no build, no drop, no lead melody, leaves space for a speaking voice.';
const BEDS = [
  { name: 'late-night', prompt: 'Soft Rhodes chords, brushed drums, round upright bass, 70 BPM, intimate after-midnight radio.' },
  { name: 'morning-light', prompt: 'Muted electric guitar, light shaker, warm bass, 95 BPM, relaxed and optimistic.' },
  { name: 'slow-pulse', prompt: 'Analogue synth pulse, soft kick, filtered pads, 100 BPM, understated night drive.' },
  { name: 'dusty-loop', prompt: 'Lo-fi drums, mellow bass, vinyl texture, sparse jazz chords, 82 BPM.' },
  { name: 'open-air', prompt: 'Beatless warm pads, slow movement, airy room tone, calm and neutral.', current: 'sounds/bed.mp3' },
];

const DRY = ' Dry, close, clean ending, no music.';
const SFX = [
  { name: 'record-scratch', sec: 1.0, prompt: 'One fast DJ vinyl scratch, back and forth.' + DRY },
  { name: 'airhorn', sec: 1.5, prompt: 'Dancehall airhorn, one quick triple blast.' + DRY },
  { name: 'applause', sec: 3.0, prompt: 'Small club audience, warm applause, fading naturally.' + DRY },
  { name: 'whoosh', sec: 1.0, prompt: 'Soft airy whoosh passing left to right.' + DRY },
  { name: 'drum-roll', sec: 2.5, prompt: 'Tight snare roll ending on one cymbal hit.' + DRY },
  { name: 'vinyl-stop', sec: 1.8, prompt: 'Turntable switched off, pitch sliding down to silence.' + DRY },
  { name: 'tape-rewind', sec: 1.5, prompt: 'Cassette rewinding fast, then a button click.' + DRY },
  { name: 'radio-tune', sec: 2.0, prompt: 'Analogue radio dial sweeping through static and faint stations.' },
  { name: 'soft-chime', sec: 1.5, prompt: 'Two warm mallet notes, rising, short tail.' },
  { name: 'sub-drop', sec: 1.5, prompt: 'Deep, smooth sub bass drop, cinematic, no impact.' + DRY },
].map(s => ({ ...s, current: `sounds/sfx/${s.name}.mp3` }));

// A jingle is one generated sound, or one with a voice mixed over it. `voiceAt`
// is where the voice starts, so a logo's notes land before the first word.
const PARTS = {
  'signal-lock': { sec: 4, prompt: 'Analogue radio dial static and tuning noise resolving into one warm sustained synth chord.' },
  'three-note': { sec: 3, prompt: 'Three-note marimba and bell radio logo, confident, short reverb.' },
  'low-swell': { sec: 5, prompt: 'Low warm synth swell with a gentle shimmer, rising slowly then fading out.' },
};
const JINGLES = [
  { name: 'signal-lock', part: 'signal-lock', fadeOut: 0.8 },
  { name: 'three-note', part: 'three-note' },
  { name: 'stay-tuned', part: 'low-swell', voiceAt: 0.7, text: () => 'Stay right there. More music next.' },
  {
    name: 'station-ident', part: 'three-note', voiceAt: 1.3,
    text: station => `You're listening to ${station}.`,
    current: 'sounds/station_ident_default.wav',
  },
];

// Integrated loudness and peak ceiling. Effects sit a little hotter because they
// are short; the peak ceiling usually decides their gain.
const LEVELS = {
  beds: { lufs: -16, peak: -1.5 },
  sfx: { lufs: -14, peak: -3 },
  jingles: { lufs: -16, peak: -1.5 },
};
const KINDS = Object.keys(LEVELS);

const { values: args } = parseArgs({
  options: {
    takes: { type: 'string', default: '1' },
    kind: { type: 'string' },
    only: { type: 'string' },
    station: { type: 'string', default: 'Sub Wave' },
    voice: { type: 'string', multiple: true },
    force: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    voices: { type: 'boolean', default: false },
    page: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const list = s => (s ? s.split(',').map(x => x.trim()).filter(Boolean) : null);
const rel = p => path.relative(OUT, p).split(path.sep).join('/');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function apiKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY.trim();
  const envFile = path.join(ROOT, '.env');
  if (!existsSync(envFile)) return '';
  const m = readFileSync(envFile, 'utf8').match(/^(?:export\s+)?ELEVENLABS_API_KEY\s*=\s*(.*)$/m);
  return m ? m[1].trim().replace(/^(['"])(.*)\1$/, '$2') : '';
}

class ApiError extends Error {
  constructor(status, detail) {
    super(`ElevenLabs answered ${status}: ${detail.slice(0, 300)}`);
    this.status = status;
  }
}

async function api(route, body) {
  const res = await fetch(API + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'xi-api-key': KEY, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => ''));
  return res;
}

// null when the key may not read the account: usage is a nicety, not a gate.
async function creditsUsed() {
  try {
    const s = await (await api('/v1/user/subscription')).json();
    return typeof s.character_count === 'number' ? s : null;
  } catch {
    return null;
  }
}

async function fetchVoices() {
  const { voices } = await (await api('/v2/voices?page_size=100')).json();
  return voices;
}

// Accepts an id or a name. Library names read "Brian - Deep, Resonant", so a name
// also matches the part before the dash.
async function resolveVoices(wanted) {
  const voices = await fetchVoices();
  return wanted.map(w => {
    const q = w.toLowerCase();
    const hit = voices.find(v => v.voice_id === w)
      || voices.find(v => (v.name || '').toLowerCase() === q)
      || voices.find(v => (v.name || '').toLowerCase().split(/\s+-\s+/)[0] === q);
    if (!hit) fail(`No voice "${w}" on this account. List them with --voices, then pass --voice NAME.`);
    return { id: hit.voice_id, name: hit.name.split(/\s+-\s+/)[0] };
  });
}

// Written beside the target and renamed, so an interrupted download is not
// mistaken for a finished take on the next run.
async function save(file, res) {
  const bytes = Buffer.from(await res.arrayBuffer());
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.part`, bytes);
  await rename(`${file}.part`, file);
}

async function ffmpeg(...argv) {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-y', ...argv], { maxBuffer: 32 << 20 });
  return stderr;
}

async function durationSec(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(stdout);
}

// One gain for the whole clip, never loudnorm, which is unreliable on a clip this
// short and would flatten an effect's shape.
async function gainFor(file, { lufs, peak }) {
  const log = await ffmpeg('-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-');
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const measuredPeak = Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1]);
  const measuredLufs = Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1]);
  if (!Number.isFinite(measuredPeak)) throw new Error(`${path.basename(file)} is silent`);
  const byPeak = peak - measuredPeak;
  // -70 is the meter's floor: too short or too quiet to have a loudness.
  return measuredLufs > -70 ? Math.min(byPeak, lufs - measuredLufs) : byPeak;
}

// Where the sound ends, when the file closes on silence; otherwise its length.
async function audibleEnd(file) {
  const total = await durationSec(file);
  const log = await ffmpeg('-i', file, '-af', 'silencedetect=n=-50dB:d=0.25', '-f', 'null', '-');
  const last = [...log.matchAll(/silence_start: ([\d.]+)(?:[\s\S]*?silence_end: ([\d.]+))?/g)].at(-1);
  if (!last) return total;
  const runsToEnd = !last[2] || Number(last[2]) > total - 0.1;
  return runsToEnd ? Number(last[1]) : total;
}

async function level(src, dest, target, { trimEnd = false, fadeOut = 0 } = {}) {
  const gain = await gainFor(src, target);
  const filters = [`volume=${gain.toFixed(2)}dB`];
  const end = trimEnd ? await audibleEnd(src) : await durationSec(src);
  if (trimEnd) filters.push(`atrim=duration=${end.toFixed(3)}`);
  if (fadeOut) filters.push(`afade=t=out:st=${(end - fadeOut).toFixed(3)}:d=${fadeOut}`);
  const codec = dest.endsWith('.wav') ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', '192k'];
  await mkdir(path.dirname(dest), { recursive: true });
  // Metadata is stripped: a tagged bed once stalled the mixer's feed (faad29d0e).
  await ffmpeg('-i', src, '-map', '0:a', '-map_metadata', '-1', '-af', filters.join(','),
    '-ar', '44100', '-ac', '2', ...codec, dest);
}

async function mixVoice(part, voice, dest, voiceAt) {
  const total = Math.max(await durationSec(part), voiceAt + (await durationSec(voice)) + 0.8);
  const partGain = await gainFor(part, { lufs: -25, peak: -9 });
  const voiceGain = await gainFor(voice, { lufs: -16, peak: -3 });
  const ms = Math.round(voiceAt * 1000);
  const stereo = 'aformat=sample_rates=44100:channel_layouts=stereo';
  await mkdir(path.dirname(dest), { recursive: true });
  await ffmpeg('-i', part, '-i', voice, '-filter_complex',
    `[0:a]${stereo},volume=${partGain.toFixed(2)}dB,apad[p];`
    + `[1:a]${stereo},volume=${voiceGain.toFixed(2)}dB,adelay=${ms}:all=1,apad[v];`
    + `[p][v]amix=inputs=2:normalize=0,atrim=duration=${total.toFixed(2)},`
    + `afade=t=out:st=${(total - 0.6).toFixed(2)}:d=0.6[out]`,
    '-map', '[out]', '-c:a', 'pcm_s16le', dest);
}

const takes = Number(args.takes);
if (!Number.isInteger(takes) || takes < 1 || takes > 10) fail('--takes must be a whole number from 1 to 10');
const kinds = list(args.kind) || KINDS;
const only = list(args.only);
const badKind = kinds.find(k => !KINDS.includes(k));
if (badKind) fail(`Unknown kind "${badKind}". Use ${KINDS.join(', ')}.`);
const everyName = [...BEDS, ...SFX, ...JINGLES].map(x => x.name);
const badName = only?.find(n => !everyName.includes(n));
if (badName) fail(`Unknown name "${badName}". Use ${everyName.join(', ')}.`);
const pick = (kind, items) => (kinds.includes(kind) ? items.filter(x => !only || only.includes(x.name)) : []);

const rawTake = (kind, name, n) => path.join(RAW, kind, `${name}-${n}.mp3`);
const rawVoice = (jingle, station, voice) =>
  path.join(RAW, 'voice', `${slug(jingle.name)}-${slug(station)}-${slug(voice)}.mp3`);

function planRequests(voices) {
  const jobs = [];
  for (let n = 1; n <= takes; n++) {
    for (const b of pick('beds', BEDS)) {
      const prompt = `${b.prompt} ${BED_TAIL}`;
      jobs.push({
        file: rawTake('beds', b.name, n), label: `bed ${b.name} take ${n} (${BED_SEC}s)`, prompt,
        route: `/v1/music?${FORMAT}`,
        body: { prompt, model_id: MUSIC_MODEL, music_length_ms: BED_SEC * 1000, force_instrumental: true },
      });
    }
    const sounds = [
      ...pick('sfx', SFX).map(s => ({ ...s, kind: 'sfx' })),
      ...[...new Set(pick('jingles', JINGLES).map(j => j.part))].map(p => ({ ...PARTS[p], name: p, kind: 'parts' })),
    ];
    for (const s of sounds) {
      jobs.push({
        file: rawTake(s.kind, s.name, n),
        label: `${s.kind === 'sfx' ? 'effect' : 'jingle part'} ${s.name} take ${n} (${s.sec}s)`, prompt: s.prompt,
        route: `/v1/sound-generation?${FORMAT}`,
        body: { text: s.prompt, model_id: SFX_MODEL, duration_seconds: s.sec, prompt_influence: 0.6 },
      });
    }
  }
  for (const j of pick('jingles', JINGLES).filter(x => x.text)) {
    for (const v of voices) {
      const text = j.text(args.station);
      jobs.push({
        file: rawVoice(j, args.station, v.name), label: `voice ${j.name} by ${v.name}`, prompt: text,
        route: `/v1/text-to-speech/${encodeURIComponent(v.id)}?${FORMAT}`,
        body: { text, model_id: TTS_MODEL },
        meta: { jingle: j.name, station: args.station, voice: v.name },
      });
    }
  }
  return jobs.filter(j => args.force || !existsSync(j.file));
}

async function loadManifest() {
  if (!existsSync(MANIFEST)) return {};
  return JSON.parse(await readFile(MANIFEST, 'utf8'));
}

// Two at a time: ElevenLabs caps concurrent music requests low on most plans.
const CONCURRENCY = 2;

async function generate(jobs, manifest) {
  let failed = 0;
  let next = 0;
  let stopped = false;
  let writing = Promise.resolve();
  const worker = async () => {
    while (!stopped && next < jobs.length) {
      const i = next++;
      const job = jobs[i];
      const tag = `[${i + 1}/${jobs.length}] ${job.label}`;
      try {
        await save(job.file, await api(job.route, job.body));
        manifest[rel(job.file)] = { prompt: job.prompt, model: job.body.model_id, at: new Date().toISOString(), ...job.meta };
        // One write at a time, or two finished takes could interleave in the file.
        writing = writing.then(() => writeFile(MANIFEST, JSON.stringify(manifest, null, 2)));
        await writing;
        console.log(`${tag}: ok`);
      } catch (err) {
        failed++;
        console.log(`${tag}: failed\n    ${err.message}`);
        // A bad key or an empty balance fails every later request the same way.
        if ((err.status === 401 || err.status === 402) && !stopped) {
          stopped = true;
          console.log('    Stopping here. Finished takes are kept, and the next run resumes.');
        }
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return failed;
}

// Rebuilt from everything on disk, not only this run, so the page is always whole.
async function build(manifest) {
  const sections = [];
  const takesOnDisk = (kind, name) => {
    const found = [];
    for (let n = 1; n <= 10; n++) if (existsSync(rawTake(kind, name, n))) found.push(n);
    return found;
  };
  let failed = 0;
  const attempt = async (label, fn) => {
    try { return await fn(); } catch (err) {
      failed++;
      console.log(`could not build ${label}: ${err.message.split('\n')[0]}`);
      return null;
    }
  };
  const finish = (id, note, src, dest, kind, prompt, shape) => attempt(id, async () => {
    await level(src, dest, LEVELS[kind], shape);
    return { id, note, src: rel(dest), sec: await durationSec(dest), prompt };
  });

  for (const [kind, items] of [['beds', BEDS], ['sfx', SFX], ['jingles', JINGLES]]) {
    const ext = kind === 'jingles' ? 'wav' : 'mp3';
    const rows = [];
    for (const item of items) {
      const clips = [];
      const rawKind = kind === 'jingles' ? 'parts' : kind;
      const rawName = kind === 'jingles' ? item.part : item.name;
      const voices = item.text
        ? Object.entries(manifest).filter(([file, m]) => m.jingle === item.name && existsSync(path.join(OUT, file)))
        : [];
      for (const n of takesOnDisk(rawKind, rawName)) {
        const raw = rawTake(rawKind, rawName, n);
        const prompt = manifest[rel(raw)]?.prompt || '';
        if (!item.text) {
          const id = `${item.name}-${n}`;
          clips.push(await finish(id, `take ${n}`, raw, path.join(OUT, kind, `${id}.${ext}`), kind, prompt,
            { trimEnd: kind === 'beds', fadeOut: item.fadeOut }));
          continue;
        }
        for (const [file, m] of voices) {
          const id = `${item.name}-${n}-${slug(m.station)}-${slug(m.voice)}`;
          clips.push(await attempt(id, async () => {
            const mix = path.join(RAW, 'mix', `${id}.wav`);
            await mixVoice(raw, path.join(OUT, file), mix, item.voiceAt);
            return finish(id, `take ${n}, ${m.voice}`, mix, path.join(OUT, kind, `${id}.${ext}`), kind, `“${m.prompt}” over: ${prompt}`);
          }));
        }
      }
      const made = clips.filter(Boolean);
      if (!made.length) continue;
      if (item.current && existsSync(path.join(ROOT, item.current))) {
        const id = `current-${item.name}`;
        const now = await finish(id, 'shipped now, level-matched', path.join(ROOT, item.current),
          path.join(OUT, 'current', `${item.name}.${ext}`), kind, item.current);
        if (now) made.unshift({ ...now, current: true });
      }
      rows.push({ name: item.name, clips: made });
    }
    if (rows.length) sections.push({ kind, rows });
  }
  if (!sections.length) return { page: null, failed };
  const page = path.join(OUT, 'index.html');
  await writeFile(page, renderPage(sections));
  return { page, failed };
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function renderPage(sections) {
  const titles = { beds: 'Beds', sfx: 'Effects', jingles: 'Jingles' };
  const clip = (name, c) => `
        <li>
          <label><input type="radio" name="${esc(name)}" value="${esc(c.id)}"${c.current ? ' data-current' : ''}>
            <span>${esc(c.note)}</span> <small>${c.sec.toFixed(1)} s</small></label>
          <audio controls preload="none" src="${esc(c.src)}" title="${esc(c.prompt)}"></audio>
        </li>`;
  const row = r => `
      <article>
        <h3>${esc(r.name)}</h3>
        <p>${esc(r.clips.find(c => !c.current).prompt)}</p>
        <ul>${r.clips.map(c => clip(r.name, c)).join('')}
        </ul>
      </article>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Imaging takes</title>
<style>
  :root { color-scheme: light dark; --line: color-mix(in srgb, currentColor 18%, transparent); }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 860px; margin: 0 auto; padding: 24px 16px 180px; }
  h1 { font-size: 1.5rem; margin: 0; } h2 { font-size: 1.2rem; margin: 40px 0 0; } h3 { font-size: 1rem; margin: 0; }
  article { border-top: 1px solid var(--line); padding: 16px 0; }
  p { margin: 2px 0 8px; opacity: .7; font-size: .9rem; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 16px; padding: 4px 0; }
  label { cursor: pointer; min-height: 32px; display: flex; align-items: center; gap: 8px; }
  small { opacity: .6; } audio { width: min(420px, 100%); height: 36px; }
  footer { position: fixed; inset: auto 0 0; background: Canvas; border-top: 1px solid var(--line); padding: 12px 16px; }
  footer div { max-width: 860px; margin: 0 auto; }
  footer label { display: block; }
  textarea { width: 100%; box-sizing: border-box; font: 13px/1.4 ui-monospace, monospace; }
</style>
</head>
<body>
<h1>Imaging takes</h1>
<p>Local test audio made with ElevenLabs. Don't commit or share these files.</p>
${sections.map(s => `<section><h2>${titles[s.kind]}</h2>${s.rows.map(row).join('')}\n</section>`).join('\n')}
<footer><div>
  <label for="picks">Your picks (<span id="count">0</span> of ${sections.reduce((n, s) => n + s.rows.length, 0)}). Copy this into the chat.</label>
  <textarea id="picks" rows="3" readonly></textarea>
</div></footer>
<script>
  const KEY = 'imaging-takes';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const radios = [...document.querySelectorAll('input[type=radio]')];
  for (const r of radios) if (saved[r.name] === r.value) r.checked = true;
  function update() {
    const picks = Object.fromEntries(radios.filter(r => r.checked).map(r => [r.name, r.value]));
    document.getElementById('picks').value = Object.values(picks).join(', ');
    document.getElementById('count').textContent = Object.keys(picks).length;
    try { localStorage.setItem(KEY, JSON.stringify(picks)); } catch {}
  }
  document.addEventListener('change', update);
  document.addEventListener('play', e => {
    for (const a of document.querySelectorAll('audio')) if (a !== e.target) a.pause();
  }, true);
  update();
</script>
</body>
</html>
`;
}

async function main() {
  if (args.help) {
    const header = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1);
    console.log(header.slice(0, header.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  const wantedVoices = args.voice || DEFAULT_VOICES;

  if (args['dry-run']) {
    const jobs = planRequests(wantedVoices.map(v => ({ id: v, name: v })));
    for (const j of jobs) console.log(`${j.label}\n    ${j.prompt}`);
    console.log(`\n${jobs.length} requests. Nothing was sent.`);
    return;
  }

  const manifest = await loadManifest();
  let failed = 0;
  if (!args.page) {
    if (!KEY) fail('No ELEVENLABS_API_KEY in the environment or the root .env. Use --dry-run to see the plan without one.');
    if (args.voices) {
      for (const v of await fetchVoices()) {
        console.log(`${v.voice_id}  ${v.name}  ${Object.values(v.labels || {}).join(', ')}`);
      }
      return;
    }
    const needsVoice = pick('jingles', JINGLES).some(j => j.text);
    const jobs = planRequests(needsVoice ? await resolveVoices(wantedVoices) : []);
    if (jobs.length) {
      await mkdir(OUT, { recursive: true });
      const before = await creditsUsed();
      failed += await generate(jobs, manifest);
      const after = before && await creditsUsed();
      console.log(after
        ? `Credits used by this run: ${after.character_count - before.character_count} (${after.character_count} of ${after.character_limit} this period)`
        : 'Credits used: unknown, this key cannot read the account.');
    } else {
      console.log('Every requested take is already on disk.');
    }
  }

  console.log('Levelling clips and building the page …');
  const built = await build(manifest);
  failed += built.failed;
  console.log(built.page ? `Listen: file://${built.page}` : 'No takes on disk yet, so there is no page.');
  if (failed) process.exitCode = 1;
}

const KEY = apiKey();
await main().catch(err => fail(err.message));
