export interface ProgrammeFormat {
  kind: string;
  showName: string;
  promise: string;
  blockLenses: [string, string, string];
  exchange: string;
  close: string;
}

const FORMATS: Record<string, ProgrammeFormat> = {
  'pervy-signal-notes': {
    kind: 'pervy-signal-notes',
    showName: 'Первый сигнал',
    promise: 'Начни с одного ясного музыкального вопроса и обещания исследовать его по ходу выпуска, не перечисляя жанры.',
    blockLenses: [
      'первое наблюдение, которое поставило вопрос',
      'деталь или контраст, который развивает вопрос',
      'что изменилось в понимании после сравнения',
    ],
    exchange: 'Диалог строится как совместное обнаружение: вопрос, проверка наблюдения, короткая реакция и новый шаг в теме.',
    close: 'Закрой первый вопрос конкретным изменением перспективы, а не итогом всего эфира.',
  },
  'blyuz-stoyka-vinyl': {
    kind: 'blyuz-stoyka-vinyl',
    showName: 'Блюз за стойкой',
    promise: 'Предложи разговор о записи и контексте без выдуманной барной сцены, личного воспоминания или жанрового перечня.',
    blockLenses: [
      'подтверждённый контекст записи',
      'слушательский контраст, явно помеченный как впечатление',
      'что этот контекст меняет в возвращении к музыке',
    ],
    exchange: 'Допускай спокойное несогласие об ощущении, но не спорь с неподтверждёнными фактами.',
    close: 'Вернись к спорному или неочевидному впечатлению выпуска и назови только то, что действительно удалось обсудить.',
  },
  'bez-granits-dossier': {
    kind: 'bez-granits-dossier',
    showName: 'Без границ',
    promise: 'Сформулируй вопрос о границах между музыкальными мирами, не обещая страны, сцены, хронологии или записи заранее.',
    blockLenses: [
      'первая подтверждённая сторона сравнения',
      'вторая сторона и точка реального контраста',
      'где прежняя граница оказывается условной',
    ],
    exchange: 'Ведущие могут менять масштаб и мягко оспаривать сравнение, но не придумывать географию, влияние или хронологию.',
    close: 'Сверни выпуск к исходной границе и скажи, насколько вопрос остался открытым.',
  },
  'jimmy-club-session': {
    kind: 'jimmy-club-session',
    showName: 'В гостях у Джимми',
    promise: 'Открой как беседу в формате сессии, не утверждая ни гостя, ни встречу, ни концерт, ни реальное присутствие кого-либо.',
    blockLenses: [
      'тема сессии и что в ней уже подтверждено',
      'вопрос одного ведущего и ответ другого',
      'наблюдение, которое ведёт разговор дальше',
    ],
    exchange: 'Пусть это будет вопрос-ответ-реакция, но присутствие, прошлое и биография персонажей не становятся доказательством.',
    close: 'Завершай как обратный обмен: ответь на исходный вопрос и оставь следующий шаг слушателю.',
  },
  'podval-underground-dig': {
    kind: 'podval-underground-dig',
    showName: 'Вечерний подвал',
    promise: 'Углуби один музыкальный вопрос без выдуманной локации, ночной легенды, backstage-истории или личного опыта.',
    blockLenses: [
      'то, что можно подтвердить о записи или контексте',
      'что остаётся неясным и почему это важно',
      'углубление через новое наблюдение или мягкое несогласие',
    ],
    exchange: 'Разговор может быть медленнее и внимательнее; впечатления звучат естественно и не подменяют проверенные сведения.',
    close: 'Вернись из глубины к исходному вопросу: назови новое наблюдение и незакрытую часть.',
  },
  'posledniy-seans-archive': {
    kind: 'posledniy-seans-archive',
    showName: 'Последний сеанс',
    promise: 'Начни с вопроса, который можно собрать из выпуска, но не обещай архивные факты, даты или находки заранее.',
    blockLenses: [
      'опорный материал и его проверенный контекст',
      'наблюдение, которое было бы иначе незаметно',
      'связь между наблюдениями выпуска',
    ],
    exchange: 'Диалог служит монтажу выпуска: возвращай детали и проверяй, что из них действительно связано.',
    close: 'Callback к главному вопросу обязателен; отличай вывод из наблюдений от общего впечатления.',
  },
};

export const PROGRAMME_FORMAT_KINDS = Object.freeze(Object.keys(FORMATS));

export function isProgrammeFormatKind(kind: unknown): boolean {
  return typeof kind === 'string' && Object.hasOwn(FORMATS, kind.trim());
}

export function resolveProgrammeFormat(show: { segmentSkill?: unknown; name?: unknown } | null | undefined): ProgrammeFormat | null {
  const kind = String(show?.segmentSkill || '').trim();
  return kind ? FORMATS[kind] ?? null : null;
}

export function programmeFormatPrompt(show: { segmentSkill?: unknown; name?: unknown } | null | undefined): string {
  const format = resolveProgrammeFormat(show);
  if (!format) return '';
  return `\n\nФормат этой программы «${format.showName}»:\n- ${format.promise}\n- Три смысловых блока: ${format.blockLenses.join('; ')}.\n- Диалог: ${format.exchange}\n- Финал: ${format.close}`;
}
