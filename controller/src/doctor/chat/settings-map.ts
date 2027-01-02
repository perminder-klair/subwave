// The station settings DJ Doc can see: an allowlist, one row each, under the
// names the admin uses. A setting that is not here does not exist for him, so a
// new key, password or prompt is private without anyone remembering to hide it.
//
// Never add a credential, a URL, a header, a persona's soul or prompt text.

export interface SettingRow {
  /** Path in settings.json. */
  key: string;
  /** The admin page and card, then the control's own label. */
  where: string;
  label: string;
  /** What the number counts, or what a value means. */
  note?: string;
  /** Read by the mixer at startup, so a change waits for a restart. */
  restart?: boolean;
}

const row = (key: string, where: string, label: string, note?: string, restart?: boolean): SettingRow => ({
  key, where, label, ...(note ? { note } : {}), ...(restart ? { restart } : {}),
});

const SELECTION = 'Settings → Music selection';
const BEHAVIOUR = 'Settings → DJ behaviour';
const LLM = 'Settings → LLM provider';
const TTS = 'Settings → TTS voice';
const STATION = 'Settings → Station';
const MIXER = 'Settings → Broadcast & mixer';
const STEMS = 'Settings → Stems';

export const SETTING_ROWS: readonly SettingRow[] = [
  row('llm.trackSelection', `${SELECTION} → Track selection`, 'Track selection', 'agentic = Agentic Tools, shortlist = Track Shortlist'),
  row('llm.shortlistPasses', `${SELECTION} → Track selection`, 'Shortlist passes'),
  row('llm.discoverySteps', `${SELECTION} → Track selection`, 'Discovery rounds per pick', '0 = automatic'),
  row('llm.requestMatching', `${SELECTION} → Request matching`, 'Request matching', 'agentic or direct'),
  row('llm.requestWebResolve', `${SELECTION} → Request matching`, 'Resolve described requests via web'),
  row('llm.agentTimeoutMs', `${SELECTION} → Agent deadline`, 'Agent deadline', 'milliseconds; the page shows seconds'),
  row('llm.noRepeatWindow', `${SELECTION} → Repeat & variety`, 'No-repeat window', 'tracks'),
  row('llm.artistVarietyWindow', `${SELECTION} → Repeat & variety`, 'Artist spacing', 'slots'),
  row('llm.genreVarietyWindow', `${SELECTION} → Repeat & variety`, 'Genre run limit', 'tracks, 0 = off'),
  row('picker.albumHours', `${SELECTION} → Repeat & variety`, 'Album cooldown', 'hours, 0 = off'),
  row('picker.minTrackLengthSeconds', `${SELECTION} → Minimum track length`, 'Minimum track length', 'seconds, 0 = off'),
  row('llm.guestMusicalLeanings', `${SELECTION} → Guest Musical Leanings`, 'Guest Musical Leanings'),
  row('djSpeakClock', BEHAVIOUR, 'Speak the clock', 'off = no clock times on air'),
  row('djTalkOnlyBetweenTracks', `${BEHAVIOUR} → Talk placement`, 'Talk only between tracks'),
  row('pauseTalkMinSeconds', `${BEHAVIOUR} → Pause-and-talk`, 'Pause-and-talk minimum length', 'seconds'),
  row('djBehaviour.previewNextShow', `${BEHAVIOUR} → Show changes`, 'Preview the next show'),
  row('djBehaviour.showWelcome', `${BEHAVIOUR} → Show changes`, 'Welcome the new show'),
  row('djBehaviour.sameHostAcknowledgement', `${BEHAVIOUR} → Show changes`, 'Acknowledge a same-host change'),
  row('djBehaviour.holdDuckBetweenSpeakers', `${BEHAVIOUR} → Banter`, 'Hold the music between presenters'),
  row('djBehaviour.releaseYearMentions', `${BEHAVIOUR} → Link style`, 'Release year mentions', 'regular, occasional or rare'),
  row('djBehaviour.recapLimit', `${BEHAVIOUR} → Prompt memory`, 'Recent lines'),
  row('djBehaviour.recapMinutes', `${BEHAVIOUR} → Prompt memory`, 'Lookback window', 'minutes'),
  row('llm.segmentRuntime', `${BEHAVIOUR} → Segments & Skills`, 'Segments & Skills', 'agentic or direct'),
  row('autoReturn.minutes', `${BEHAVIOUR} → Back to Auto`, 'Back to Auto', 'minutes'),
  row('llm.reasoning', `${LLM} → Reasoning`, 'Reasoning'),
  row('llm.maxOutputTokens', `${LLM} → Reasoning`, 'Max response size', 'tokens, 0 = default'),
  row('llm.numCtx', `${LLM} → Provider`, 'Context window (num_ctx)', 'Ollama only'),
  row('llm.dailyTokenCap', `${LLM} → Daily token budget`, 'Daily token cap', 'tokens, 0 = no cap'),
  row('llm.budgetSoftPct', `${LLM} → Daily token budget`, 'Soft threshold', 'percent'),
  row('llm.exemptRequests', `${LLM} → Daily token budget`, 'Always answer requests'),
  row('llm.pauseWhenEmpty', `${LLM} → Idle behaviour`, 'Pause DJ when empty'),
  row('tts.enabled', `${TTS} → Station voice`, 'DJ speech', 'off = music only'),
  row('tts.defaultEngine', `${TTS} → Voice engine`, 'Engine'),
  row('tts.voiceLevelling', `${TTS} → Voice levelling`, 'Voice levelling'),
  row('tts.fallback.enabled', `${TTS} → Fallback voice`, 'Fallback voice'),
  row('requests.enabled', `${STATION} → Listener requests`, 'Accept requests'),
  row('requests.maxPending', `${STATION} → Listener requests`, 'Max queued requests'),
  row('requests.cooldownSec', `${STATION} → Listener requests`, 'Seconds between requests'),
  row('requests.perIpHourlyCap', `${STATION} → Listener requests`, 'Per-listener hourly cap'),
  row('requests.globalHourlyCap', `${STATION} → Listener requests`, 'Station hourly cap'),
  row('requests.repeatCooldownMin', `${STATION} → Listener requests`, 'Repeat cooldown', 'minutes'),
  row('requests.onePendingPerIp', `${STATION} → Listener requests`, 'One request per listener at a time'),
  row('crossfadeDuration', MIXER, 'Crossfade duration', 'seconds', true),
  row('loudness.targetLufs', MIXER, 'Target loudness', 'LUFS'),
  row('maxTrackSeconds', MIXER, 'Maximum track length', 'seconds, 0 = no limit'),
  row('silenceTrim.enabled', `${MIXER} → Dead-air trim`, 'Trim silent edges'),
  row('transitions.fadeAudibleEnd', MIXER, 'Cut fade endings at their audible end'),
  row('transitions.equalPowerCrossfade', MIXER, 'Equal-power crossfade curve', undefined, true),
  row('transitions.stemMixes', STEMS, 'Stem mixes', 'needs the heavy analyzer and a presenter in DJ mode'),
  row('transitions.stemMixFirst', STEMS, 'Try first', 'blend = Stem Blend, beats = Stem Beats'),
  row('transitions.pairDrain', STEMS, 'Pair-aware transitions', 'off also stops stem mixes'),
  row('audio.wholeTrackBeatGrids', STEMS, 'Whole-track beat grids', 'stem mixes need them'),
  row('stream.opusEnabled', MIXER, 'Opus stream', undefined, true),
  row('stream.aacEnabled', MIXER, 'AAC stream', undefined, true),
  row('stream.flacEnabled', MIXER, 'FLAC stream', undefined, true),
  row('jingleRatio', 'Imaging → Jingles', 'Jingle ratio', 'one jingle every N tracks, 0 = off', true),
  row('sfx.enabled', 'Imaging → SFX', 'Sound effects'),
  row('beds.enabled', 'Imaging → Beds', 'Talk beds'),
  row('beds.thresholdSec', 'Imaging → Beds', 'Bed when the DJ talks longer than', 'seconds'),
  row('lyrics.enabled', 'Settings → Listeners', 'Lyrics panel'),
  row('likes.enabled', 'Settings → Listeners', 'Heart button'),
  row('archive.enabled', 'Settings → Archives', 'Record the broadcast to disk', undefined, true),
  row('archive.retentionDays', 'Settings → Archives', 'Keep recordings for', 'days'),
  row('backups.cadence', 'Settings → Backup', 'Automatic backups', 'off, daily, weekly or monthly'),
  row('audio.wholeFile', 'Settings → Library tagger', 'Whole-file analysis'),
  row('audio.embeddings', 'Settings → Library tagger', 'Audio embeddings'),
  row('audio.vocalActivity', 'Settings → Library tagger', 'Vocal activity'),
  row('audio.analyzeQuietOnly', 'Settings → Library tagger', 'Analyse only when nobody is listening'),
  row('tagger.auto.mode', 'Settings → Library tagger', 'Scheduled tagging', 'off or daily'),
];

export type SettingValue = string | number | boolean;

export function readSetting(settings: unknown, key: string): SettingValue | undefined {
  let at: any = settings;
  for (const part of key.split('.')) at = at?.[part];
  return typeof at === 'string' || typeof at === 'number' || typeof at === 'boolean' ? at : undefined;
}

export interface SettingReading extends SettingRow { value: SettingValue }

/** Rows the station has a value for; `about` keeps those whose words match. */
export function readSettings(settings: unknown, about = ''): SettingReading[] {
  const words = about.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const all = SETTING_ROWS.flatMap((r) => {
    const value = readSetting(settings, r.key);
    return value === undefined ? [] : [{ ...r, value }];
  });
  if (!words.length) return all;
  const hits = all.filter((r) => {
    const text = `${r.key} ${r.where} ${r.label} ${r.note ?? ''}`.toLowerCase();
    return words.some((w) => text.includes(w));
  });
  return hits.length ? hits : all;
}
