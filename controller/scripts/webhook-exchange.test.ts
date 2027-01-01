// Stage 5 sender contract: co-hosted speech stays one legacy webhook event,
// with ordered per-turn identity for receivers that opt into the new field.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { listen as listenHttp } from './test-utils/http.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-webhook-exchange-'));
process.env.STATE_DIR = stateRoot;

const {
  DJ_EXCHANGE_TURN_TEXT_MAX,
  djExchangePayload,
  notifyDjExchange,
} = await import('../src/broadcast/webhooks.js');
const { notifySpoken } = await import('../src/broadcast/voice-events.js');
const { setCache } = await import('../src/settings/store.js');

after(async () => {
  setCache(null);
  await removeTempDir(stateRoot);
});

const jimmy = { id: 'p_jimmy', name: 'Джимми' };
const marta = { id: 'p_marta', name: 'Марта' };
const jimmyMarta20261229 = [
  {
    persona: jimmy,
    text: 'У этой версии есть ясный ход: пауза перед припевом держит внимание.',
  },
  {
    persona: marta,
    text: 'Звучит почти как задержка дыхания, но трек при этом не останавливается.',
  },
  {
    persona: jimmy,
    text: 'Что именно подтверждает карточка об этом месте?',
  },
  {
    persona: marta,
    text: 'В данных указан укороченный вход второго припева в этой версии.',
  },
  {
    persona: jimmy,
    text: 'Тогда слушаем возврат к припеву уже через эту выдержанную паузу.',
  },
];

test('the 2026-12-29 Jimmy/Marta exchange preserves every turn and identity', () => {
  const payload = djExchangePayload(jimmyMarta20261229, 'programme-feature');
  assert.equal(
    payload.text,
    jimmyMarta20261229.map(line => `${line.persona.name}: ${line.text}`).join('\n'),
  );
  assert.deepEqual(payload.turns, jimmyMarta20261229.map((line, position) => ({
    speakerId: line.persona.id,
    speakerName: line.persona.name,
    text: line.text,
    kind: 'programme-feature',
    position,
  })));
  assert.deepEqual(payload.turns?.map(turn => turn.position), [0, 1, 2, 3, 4]);
});

test('turn text is sanitized and bounded independently without dropping a later turn', () => {
  const first = `<b>${'a'.repeat(DJ_EXCHANGE_TURN_TEXT_MAX + 40)}</b>`;
  const second = `Марта: <i>${'б'.repeat(80)}</i>`;
  const payload = djExchangePayload([
    { persona: jimmy, text: first },
    { persona: marta, text: second },
  ], 'programme-intro');

  assert.equal(payload.turns?.length, 2);
  assert.equal(payload.turns?.[0].text.length, DJ_EXCHANGE_TURN_TEXT_MAX);
  assert.ok(payload.turns?.[0].text.endsWith('\u2026'));
  assert.equal(payload.turns?.[1].text, second.replace(/<\/?i>/g, ''));
  assert.equal(payload.turns?.[1].position, 1);
  assert.ok(payload.turns?.[1].text.length > 0);
  assert.equal(payload.text, `Джимми: ${first}\nМарта: ${second}`);
});

test('solo and one-speaker events keep the legacy payload shape', () => {
  const aggregate = djExchangePayload([
    { persona: jimmy, text: 'Одна короткая реплика.' },
  ], 'programme-outro');
  assert.deepEqual(aggregate, {
    text: 'Джимми: Одна короткая реплика.',
    kind: 'programme-outro',
  });
  assert.ok(!('turns' in aggregate));
});

async function withHookServer(fn: (received: Record<string, any>[]) => Promise<void>) {
  const received: Record<string, any>[] = [];
  const { server, port, close } = await listenHttp((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      received.push(JSON.parse(raw));
      res.writeHead(200).end('ok');
    });
  });
  setCache({
    webhooks: [{
      id: 'stage5_sender',
      url: `http://127.0.0.1:${port}/hook`,
      events: ['dj.say'],
      enabled: true,
      authHeader: '',
    }],
  });
  try {
    await fn(received);
  } finally {
    setCache(null);
    server.closeAllConnections();
    await close();
  }
}

async function waitForEvent(received: Record<string, any>[], event: string) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const found = received.find(item => item.event === event);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`no ${event} webhook received`);
}

test('the sender emits exactly one event with the exact full exchange', async () => {
  await withHookServer(async received => {
    notifyDjExchange(jimmyMarta20261229, 'programme-feature');
    const event = await waitForEvent(received, 'dj.say');
    await new Promise(resolve => setTimeout(resolve, 50));

    assert.equal(received.filter(item => item.event === 'dj.say').length, 1);
    assert.equal(event.kind, 'programme-feature');
    assert.equal(event.text, jimmyMarta20261229.map(line => `${line.persona.name}: ${line.text}`).join('\n'));
    assert.deepEqual(event.turns, djExchangePayload(jimmyMarta20261229, 'programme-feature').turns);
  });
});

test('solo dj.say emission does not gain a turns field', async () => {
  await withHookServer(async received => {
    notifySpoken({
      voiceId: 'solo-1',
      kind: 'programme-outro',
      channel: 'say',
      text: 'Возвращаемся к музыке.',
      durationMs: 1_000,
      airedAt: Date.now(),
      personaId: jimmy.id,
      personaName: jimmy.name,
    });
    const event = await waitForEvent(received, 'dj.say');
    assert.equal(event.text, 'Возвращаемся к музыке.');
    assert.ok(!('turns' in event));
  });
});
