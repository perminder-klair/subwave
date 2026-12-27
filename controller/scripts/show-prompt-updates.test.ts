import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { prepareHouseRules, prepareShowTopic, SHOW_TOPIC_ADDITIONS } from '../src/skills/show-prompt-updates.js';

const house = `СТАНЦИЯ: «Андеграунд Холл» — русскоязычное музыкальное радио. Ведущие работают в эфирной радиостудии у микрофона (никаких барных стоек, стаканов и бытового реквизита). К слушателю обращайся на «ты». Не привязывай эфир к городу, погоде и часовому поясу; никогда не говори «добрый вечер/утро/день/ночи».
СТИЛЬ FM-ВЕДУЩЕГО: ты не слышишь аудиофайл трека, поэтому НИКОГДА не оценивай и не описывай на слух вокал, мелодию, тембр, ритм, сведение и звук песни («мелодия держит», «голос звучит по-своему», «своя интонация», «внутренний пульс», «не отпускает до конца», «плотный грув», «мне нравится, что…»). Говори ТОЛЬКО проверенные факты диджея: кто звучит, название трека, альбом, год выпуска, страна, инструментал или реальный факт из справки. Никогда не переводи и не обыгрывай названия песен, не поучай слушателя («настройся», «слушать внимательно», «о чём подумать»), не хвали собственную подборку в финале («было тепло», «подборка получилась…») и никогда не используй обороты «без лишней/лишнего/лишних…», «без спешки/суеты», «тихо и по делу». Про чат говори одной нейтральной фразой («заявки на треки и сообщения оставляй в чате лобби клуба»). Всегда ставь букву «ё». Годы пиши цифрами («2016 года»).
ФАКТЫ: не выдумывай города, инструменты, темп, биографии и альбомы. «Тишина зала», «Камин зала» и «Антракт» — не ведущие и не песни.`;

const topics: Record<string, string> = {
  posledniy_seans: 'Поздний час блюза, джаза, даунтемпо и инструментальной музыки на «Андеграунд Холле». Ведёт Джимми, в студии с ним Марта.',
  pervy_signal: 'Утренний час инди, фолка и мелодичной альтернативы на «Андеграунд Холле». Ведёт Марта, в студии с ней Джимми.',
  blyuz_za_stoykoy: 'Дневной час блюза, джаза и соула на «Андеграунд Холле». Ведёт Джимми, в студии с ним Марта.',
  bez_granits: 'Час независимой музыки разных стран и сцен — рок, инди, фанк, соул, регги, фолк и электроника. Ведёт Марта, в студии с ней Джимми.',
  v_gostyah_u_jimmy: 'Гитарный час «Андеграунд Холла»: рок, панк, нью-вейв, рок-н-ролл, альтернатива и метал. Ведёт Джимми, в студии с ним Марта.',
  vecherniy_podval: 'Вечерний час тяжёлой и сырой гитарной сцены: панк, пост-панк, нью-вейв, альтернатива и метал. Ведёт Джимми, в студии с ним Марта.',
};

test('house rule preview preserves brand, CTA, and no-audio safety', () => {
  const updated = prepareHouseRules(house);
  assert.ok(updated.includes('«Андеграунд Холл»'));
  assert.ok(updated.includes('заявки на треки и сообщения оставляй в чате лобби клуба'));
  assert.ok(updated.includes('ты не слышишь аудиофайл трека'));
  assert.ok(updated.includes('мнение или личную реакцию') || updated.includes('Мнение или личную реакцию'));
  assert.ok(!updated.includes('Говори ТОЛЬКО проверенные факты диджея'));
  assert.ok(!updated.includes('не хвали собственную подборку'));
  assert.throws(() => prepareHouseRules('an operator changed this field'));
  assert.throws(() => prepareHouseRules(house + house));
});

test('each show preview appends its own direction without changing its existing topic', () => {
  assert.deepEqual(Object.keys(SHOW_TOPIC_ADDITIONS), Object.keys(topics));
  assert.equal(new Set(Object.values(SHOW_TOPIC_ADDITIONS)).size, 6);
  for (const [id, topic] of Object.entries(topics)) {
    const updated = prepareShowTopic(id, topic);
    assert.ok(updated.startsWith(`${topic} `));
    assert.ok(updated.endsWith(SHOW_TOPIC_ADDITIONS[id]));
    assert.throws(() => prepareShowTopic(id, updated));
  }
  assert.throws(() => prepareShowTopic('other', 'Topic'));
  assert.throws(() => prepareShowTopic('pervy_signal', 'x'.repeat(2000)));
});

test('preview CLI reads only the supplied field and outputs the proposed text', () => {
  const script = resolve('scripts', 'prepare-show-prompts.ts');
  const output = execFileSync(process.execPath, ['--import', 'tsx', script, 'house'], { input: house, encoding: 'utf8' });
  assert.equal(output, `${prepareHouseRules(house)}\n`);
});
