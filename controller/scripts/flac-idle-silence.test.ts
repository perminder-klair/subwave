// While the programme is paused (idle or off air) the mounts serve silence:
// digital zeros on every mount but /stream.flac, and ~-86 dB noise under
// /stream.flac alone (radio.liq's IDLE GATE and FLAC IDLE DITHER comments,
// liquidsoap/CLAUDE.md).
//
// FLAC must never get pure digital zeros: it encodes them as SUBFRAME_CONSTANT
// (measured ~1.6 kbps, 0 mid-stream Ogg pages in 5 s), delaying libogg page
// flushes (~47 s) past Icecast's 10 s source-timeout and tearing down
// /stream.flac while idle (#2444). The noise codes at ~141 kbps and keeps it
// connected. Every other mount is CBR and codes zeros at its full bitrate
// (measured on 2.4.6), and the noise cost LAME 2 points of a core while idle, so
// it is served in front of the FLAC encoder only, by a switch that passes the
// chain through while playing (FLAC gets it bit for bit) and replays no
// metadata on resume (a replayed title would start a new Ogg section). Never a
// muxer adding the noise to the chain: it walks the whole chain a second time
// every frame, 0.85 points of a core while playing with FLAC on.
//
// The checks read the sources the two gates select rather than pinning their
// text: a bound name is followed to its expression, and the noise may be any
// amplify() call, named arguments in any order, whose gain is a small positive
// literal over noise().
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const RADIO_PATH = new URL('../../liquidsoap/radio.liq', import.meta.url);
const RADIO = readFileSync(RADIO_PATH, 'utf8');

/** -80 dBFS: the loudest noise that still counts as inaudible here. */
const MAX_DITHER_GAIN = 0.0001;

function stripComments(source: string): string {
  return source.replace(/#<[\s\S]*?(>#|$)|#[^\n]*/g, ' ');
}

/** Index just past the bracket closing the one opening at `open`. */
function closeOf(code: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const stack: string[] = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '"') {
      i = code.indexOf('"', i + 1);
      assert.notEqual(i, -1, 'unterminated string');
    } else if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  assert.fail(`unbalanced bracket at ${open}`);
}

/** Top-level comma-separated items of the bracketed text `inner`. */
function splitTopLevel(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"') i = inner.indexOf('"', i + 1);
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(inner.slice(start).trim());
  return out.filter((s) => s.length > 0);
}

/** `expr` as it stands when it is a call, or a bound name followed to its last
 *  binding in `code` before `before`. */
function resolve(code: string, expr: string, before: number): string {
  if (!/^[A-Za-z_][\w.]*$/.test(expr)) return expr;
  const bindings = [...code.slice(0, before).matchAll(new RegExp(`(?:^|\\n)\\s*${expr}\\s*=\\s*`, 'g'))];
  const binding = bindings.at(-1);
  assert.ok(binding, `${expr} must be bound before it is used`);
  const exprStart = binding.index + binding[0].length;
  const call = code.slice(exprStart).match(/^[\w.]+\s*\(/);
  assert.ok(call, `${expr} must be bound to a call`);
  return code.slice(exprStart, closeOf(code, exprStart + call[0].length - 1));
}

/** The sources the switch with this id selects, its programme_paused() case
 *  and its {true} case (`live` as written, a name left unresolved), and its
 *  named arguments. */
function gateCases(source: string, id: string): { paused: string; live: string; named: Map<string, string> } {
  const code = stripComments(source);
  const idIdx = code.indexOf(`id="${id}"`);
  assert.notEqual(idIdx, -1, `the ${id} switch must exist in radio.liq`);
  const switchStart = code.lastIndexOf('switch(', idIdx);
  assert.notEqual(switchStart, -1, `${id} must be a switch(...)`);
  const open = switchStart + 'switch'.length;
  const args = splitTopLevel(code.slice(open + 1, closeOf(code, open) - 1));
  const list = args.find((a) => a.startsWith('['));
  assert.ok(list, `${id} must take a list of cases`);
  const cases = splitTopLevel(list.slice(1, -1));
  const target = (pred: RegExp) => {
    const c = cases.find((x) => pred.test(x));
    assert.ok(c, `${id} must have a ${pred} case`);
    const [, t] = splitTopLevel(c.slice(1, -1));
    assert.ok(t, `${id}'s case must select a source`);
    return t;
  };
  const named = new Map(
    args.filter((a) => /^\w+\s*=/.test(a)).map((a) => [a.split('=')[0].trim(), a.slice(a.indexOf('=') + 1).trim()]),
  );
  return {
    // {programme_paused()}, or the idle_mode ref itself (the FLAC gate: off air
    // the FLAC output does not exist, so idle is the whole pause there).
    paused: resolve(code, target(/^\(\s*(\{\s*programme_paused\s*\(\s*\)\s*\}|idle_mode\s*,)/), switchStart),
    live: target(/^\(\s*\{\s*true\s*\}/),
    named,
  };
}

function assertDither(expr: string): void {
  assert.doesNotMatch(expr, /\bblank\s*\(/, 'FLAC must never be fed blank() while paused');
  const call = expr.match(/^amplify\s*\(/);
  assert.ok(call, `the FLAC idle source must be amplify(...) over noise(), got: ${expr}`);
  const args = splitTopLevel(expr.slice(call[0].length, -1));
  const named = new Map(
    args.filter((a) => /^\w+\s*=/.test(a)).map((a) => [a.split('=')[0].trim(), a.slice(a.indexOf('=') + 1).trim()]),
  );
  const positional = args.filter((a) => !/^\w+\s*=/.test(a));

  // liquidsoap/CLAUDE.md: the default override reads liq_amplify off the source.
  assert.equal(named.get('override'), 'null', 'amplify must pass override=null');
  assert.equal(positional.length, 2, 'amplify takes a gain and a source');
  const [gainText, inner] = positional;
  assert.match(inner, /^noise\s*\(/, 'the amplified source must be noise()');
  assert.match(gainText, /^[0-9.eE+-]+$/, 'dither gain must be a literal');
  const gain = Number(gainText);
  assert.ok(Number.isFinite(gain) && gain > 0 && gain <= MAX_DITHER_GAIN, `dither gain ${gain} must be > 0 and <= -80 dBFS`);
}

/** The code of the FLAC branch of make_stream_outputs, up to its output. */
function flacBranch(source: string): string {
  const code = stripComments(source);
  const start = code.indexOf('if flac_enabled() then');
  assert.notEqual(start, -1, 'the FLAC mount must be built behind flac_enabled()');
  const end = code.indexOf('output.icecast(', start);
  assert.notEqual(end, -1, 'the FLAC branch must build an output');
  return code.slice(start, end);
}

function assertIdleShape(source: string): void {
  const main = gateCases(source, 'idle_gate');
  assert.match(main.paused, /^blank\s*\(/, 'the idle gate must serve digital zeros: every mount but FLAC codes them at its full bitrate');

  const flac = gateCases(source, 'flac_idle_gate');
  assertDither(flac.paused);

  const code = stripComments(source);
  const def = code.indexOf('def flac_idle_dither(');
  assert.notEqual(def, -1, 'flac_idle_dither must be defined');
  const param = code.slice(def).match(/^def flac_idle_dither\(\s*(\w+)\s*\)/);
  assert.ok(param, 'flac_idle_dither takes the chain');
  assert.equal(flac.live, param[1], 'while playing the FLAC gate must pass the chain through, so FLAC gets it bit for bit');
  assert.equal(flac.named.get('replay_metadata'), 'false', 'the FLAC gate must replay no metadata: a replayed title starts a new Ogg section on resume');
  assert.equal(flac.named.get('track_sensitive'), 'false', 'the FLAC gate follows the pause at once, as the idle gate does');
  const body = code.slice(def, code.indexOf('\nend', def));
  assert.doesNotMatch(body, /\bsource\s*\(|track\.audio\.add|\badd\s*\(/,
    'never a muxer or add over the chain: it walks the whole chain a second time every frame');

  assert.equal(code.split('flac_idle_dither(').length - 1, 2, 'flac_idle_dither is defined once and called once');
  const branch = flacBranch(source);
  const call = branch.match(/(\w+)\s*=\s*flac_idle_dither\(\s*radio\s*\)/);
  assert.ok(call, 'the FLAC branch must take flac_idle_dither(radio)');
  assert.match(branch, new RegExp(`flac_source\\s*=\\s*if flac_titles\\(\\) then \\(${call[1]}\\s*:\\s*source\\) else source\\.drop\\.metadata\\(${call[1]}\\) end`),
    'both FLAC title modes must read the dithered source');
}

test('while paused: digital zeros on the idle gate, ~-86 dB noise in front of the FLAC encoder alone', () => {
  assertIdleShape(RADIO);
});

test('accepts an equivalent rewrite of the FLAC noise: inline, named arguments reordered', () => {
  const inline = RADIO.replace(
    /\(\s*idle_mode\s*,\s*dither\s*\)/,
    '({programme_paused()}, amplify(0.00003, override=null, id="x", noise()))',
  );
  assert.notEqual(inline, RADIO, 'fixture must rewrite the FLAC idle case');
  assertIdleShape(inline);
});

test('rejects noise back on the idle gate: MP3, Opus and AAC would code it again', () => {
  const noisy = RADIO.replace(/\bidle_silence\s*=\s*blank\([^\n]*/, 'idle_silence = amplify(id="idle_silence", override=null, 0.00005, noise())');
  assert.notEqual(noisy, RADIO, 'fixture must rebind idle_silence');
  assert.throws(() => assertIdleShape(noisy), /must serve digital zeros/);
});

test('rejects blank() in front of FLAC while paused, and a FLAC mount built without the noise', () => {
  const bound = RADIO.replace(/\bdither\s*=\s*amplify\([^\n]*/, 'dither = blank(id="flac_idle_dither")');
  assert.notEqual(bound, RADIO, 'fixture must rebind the FLAC noise');
  assert.throws(() => assertIdleShape(bound), /must never be fed blank\(\)/);

  const bare = RADIO.replace(/(\w+)\s*=\s*flac_idle_dither\(\s*radio\s*\)\n/, '$1 = radio\n');
  assert.notEqual(bare, RADIO, 'fixture must drop the noise from the FLAC branch');
  assert.throws(() => assertIdleShape(bare), /called once|flac_idle_dither\(radio\)/);
});

test('rejects noise while playing: FLAC would no longer be the chain bit for bit', () => {
  const live = RADIO.replace(/\(\{\s*true\s*\}\s*,\s*s\s*\)/, '({true}, dither)');
  assert.notEqual(live, RADIO, 'fixture must rewrite the FLAC playing case');
  assert.throws(() => assertIdleShape(live), /bit for bit/);
});

test('rejects a FLAC gate that replays metadata, and the noise added to the chain by a muxer', () => {
  const replay = RADIO.replace(/\n(\s*)replay_metadata=false,\n/, '\n');
  assert.notEqual(replay, RADIO, 'fixture must drop replay_metadata=false');
  assert.throws(() => assertIdleShape(replay), /replay no metadata/);

  const muxed = RADIO.replace(/(def flac_idle_dither\(s\) =\n)/,
    '$1  music = source.tracks(s)\n  s = source(music.{audio = track.audio.add(normalize=false, [music.audio, music.audio])})\n');
  assert.notEqual(muxed, RADIO, 'fixture must add a muxer to the builder');
  assert.throws(() => assertIdleShape(muxed), /never a muxer/);
});

test('rejects zero gain, audible gain and a missing override=null', () => {
  const gainOf = (g: string) => RADIO.replace(/(dither\s*=\s*amplify\([^\n]*?override=null,\s*)[0-9.eE+-]+/, `$1${g}`);
  for (const g of ['0', '0.01']) {
    const fixture = gainOf(g);
    assert.notEqual(fixture, RADIO, `fixture must set gain ${g}`);
    assert.throws(() => assertIdleShape(fixture), /dither gain/);
  }

  const noOverride = RADIO.replace(/(dither\s*=\s*amplify\([^\n]*?)override=null,\s*/, '$1');
  assert.notEqual(noOverride, RADIO, 'fixture must drop override=null');
  assert.throws(() => assertIdleShape(noOverride), /override=null/);
});
