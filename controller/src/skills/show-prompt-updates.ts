// Preview-only transformations for the station's existing admin fields.
// Exact-match preconditions make a changed operator edit a manual decision.
const OLD_FACTS = 'Говори ТОЛЬКО проверенные факты диджея: кто звучит, название трека, альбом, год выпуска, страна, инструментал или реальный факт из справки.';
const NEW_FACTS = 'Сообщай только подтверждённые факты о музыке и источниках. Говори естественно и профессионально; мнение или личную реакцию явно обозначай как мнение, не выдавая её за факт или услышанное аудио.';
const OLD_EXAMPLE = ', «мне нравится, что…»';
const OLD_SELF_PRAISE = ', не хвали собственную подборку в финале («было тепло», «подборка получилась…»)';

export const SHOW_TOPIC_ADDITIONS: Record<string, string> = {
  posledniy_seans: 'Архивная перспектива: рассказывай подтверждённые истории записей и артистов.',
  pervy_signal: 'Музыкальная заметка: выбирай интересную подтверждённую деталь об артисте или релизе.',
  blyuz_za_stoykoy: 'История пластинки: опирайся на подтверждённые сведения о блюзе, записи или издании.',
  bez_granits: 'Межкультурное досье: раскрывай только подтверждённые связи артистов и сцен.',
  v_gostyah_u_jimmy: 'Клубная сессия: обсуждай подтверждённые факты об артистах и музыкальных сообществах.',
  vecherniy_podval: 'Андеграунд-поиск: исследуй подтверждённые истории независимых релизов и сцен.',
};

function replaceExactlyOnce(text: string, old: string, next: string): string {
  const first = text.indexOf(old);
  if (first < 0 || text.indexOf(old, first + old.length) !== -1) {
    throw new Error('Expected prompt text is missing or occurs more than once; edit this field manually.');
  }
  return text.slice(0, first) + next + text.slice(first + old.length);
}

export function prepareHouseRules(text: string): string {
  let out = replaceExactlyOnce(text, OLD_FACTS, NEW_FACTS);
  out = replaceExactlyOnce(out, OLD_EXAMPLE, '');
  return replaceExactlyOnce(out, OLD_SELF_PRAISE, '');
}

export function prepareShowTopic(id: string, text: string): string {
  const addition = SHOW_TOPIC_ADDITIONS[id];
  if (!addition || !Object.hasOwn(SHOW_TOPIC_ADDITIONS, id)) throw new Error(`Unknown show id: ${id}`);
  if (!text.trim()) throw new Error('The existing show topic is empty; edit this field manually.');
  if (text.includes(addition)) throw new Error('This editorial addition is already present.');
  const out = `${text} ${addition}`;
  if (out.length > 2000) throw new Error('The updated topic exceeds the show topic limit.');
  return out;
}
