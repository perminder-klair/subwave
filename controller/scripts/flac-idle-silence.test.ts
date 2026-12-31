// The idle gate must not feed pure digital zeros (blank()) into %ogg(%flac):
// FLAC encodes constant zeros as SUBFRAME_CONSTANT (measured ~1.6 kbps, 0
// mid-stream Ogg pages in 5 s), delaying libogg page flushes (~47 s) past
// Icecast's 10 s source-timeout and tearing down /stream.flac while idle.
// Low-level dither (~-86 dB) encodes at ~144 kbps (~3 Ogg pages/s, ~350 ms/page),
// keeping /stream.flac connected. Known limit: FLAC's burst then holds ~139 s
// of idle dither (radio.liq's idle_gate comment, liquidsoap/CLAUDE.md).
//
// The check reads the source programme_paused() selects rather than pinning its text:
// it follows a bound name to its expression, and accepts any amplify() call,
// named arguments in any order, whose gain is a small positive literal over
// noise().
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const RADIO_PATH = new URL('../../liquidsoap/radio.liq', import.meta.url);
const RADIO = readFileSync(RADIO_PATH, 'utf8');

/** -80 dBFS: the loudest dither that still counts as inaudible here. */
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

/** The expression programme_paused() selects in the idle_gate switch, with a bound
 *  name followed to the last binding before the switch. */
function idleSource(source: string): string {
  const code = stripComments(source);
  const gateIdx = code.indexOf('id="idle_gate"');
  assert.notEqual(gateIdx, -1, 'idle_gate switch must exist in radio.liq');
  const switchStart = code.lastIndexOf('switch(', gateIdx);
  assert.notEqual(switchStart, -1, 'idle_gate must be a switch(...)');
  const open = switchStart + 'switch'.length;
  const args = splitTopLevel(code.slice(open + 1, closeOf(code, open) - 1));

  const list = args.find((a) => a.startsWith('['));
  assert.ok(list, 'idle_gate must take a list of cases');
  const idleCase = splitTopLevel(list.slice(1, -1)).find((c) => /^\(\s*\{\s*programme_paused\s*\(\s*\)\s*\}/.test(c));
  assert.ok(idleCase, 'idle_gate must have a programme_paused() case');
  const [, target] = splitTopLevel(idleCase.slice(1, -1));
  assert.ok(target, 'the programme_paused() case must select a source');

  if (!/^[A-Za-z_][\w.]*$/.test(target)) return target;
  const bindings = [...code.slice(0, switchStart).matchAll(new RegExp(`(?:^|\\n)\\s*${target}\\s*=\\s*`, 'g'))];
  const binding = bindings.at(-1);
  assert.ok(binding, `${target} must be bound before idle_gate`);
  const exprStart = binding.index + binding[0].length;
  const call = code.slice(exprStart).match(/^[\w.]+\s*\(/);
  assert.ok(call, `${target} must be bound to a call`);
  return code.slice(exprStart, closeOf(code, exprStart + call[0].length - 1));
}

function assertIdleGateUsesDither(source: string): void {
  const expr = idleSource(source);

  assert.doesNotMatch(expr, /\bblank\s*\(/, 'idle_gate must not feed blank() to Ogg-FLAC');
  const call = expr.match(/^amplify\s*\(/);
  assert.ok(call, `idle source must be amplify(...) over noise(), got: ${expr}`);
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

test('idle_gate uses low-level dither instead of blank() so Ogg-FLAC stays connected while idle', () => {
  assertIdleGateUsesDither(RADIO);
});

test('accepts an equivalent rewrite: inline source, named arguments reordered', () => {
  const inline = RADIO.replace(
    /\(\{\s*programme_paused\s*\(\s*\)\s*\}\s*,\s*idle_silence\s*\)/,
    '({programme_paused()}, amplify(0.00003, override=null, id="x", noise()))',
  );
  assert.notEqual(inline, RADIO, 'fixture must rewrite the idle case');
  assertIdleGateUsesDither(inline);
});

test('rejects blank() in idle_gate on the blank check itself', () => {
  const bound = RADIO.replace(/\bidle_silence\s*=\s*amplify\([^\n]*/, 'idle_silence = blank(id="idle_silence")');
  assert.notEqual(bound, RADIO, 'fixture must rebind idle_silence');
  assert.throws(() => assertIdleGateUsesDither(bound), /must not feed blank\(\)/);

  const inline = RADIO.replace(
    /\(\{\s*programme_paused\s*\(\s*\)\s*\}\s*,\s*idle_silence\s*\)/,
    '({programme_paused()}, blank(id="idle_silence"))',
  );
  assert.notEqual(inline, RADIO, 'fixture must rewrite the idle case');
  assert.throws(() => assertIdleGateUsesDither(inline), /must not feed blank\(\)/);
});

test('rejects zero gain, audible gain and a missing override=null', () => {
  const gainOf = (g: string) => RADIO.replace(/(idle_silence\s*=\s*amplify\([^\n]*?override=null,\s*)[0-9.eE+-]+/, `$1${g}`);
  for (const g of ['0', '0.01']) {
    const fixture = gainOf(g);
    assert.notEqual(fixture, RADIO, `fixture must set gain ${g}`);
    assert.throws(() => assertIdleGateUsesDither(fixture), /dither gain/);
  }

  const noOverride = RADIO.replace(/(idle_silence\s*=\s*amplify\([^\n]*?)override=null,\s*/, '$1');
  assert.notEqual(noOverride, RADIO, 'fixture must drop override=null');
  assert.throws(() => assertIdleGateUsesDither(noOverride), /override=null/);
});
