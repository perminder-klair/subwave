// PROTOTYPE, throwaway. The Soundcheck's brain: machine + answers → a plan.
// Pure (no DOM, no React), so this is the part worth keeping if the idea holds.
// Setting names, pages and defaults are the real ones; the machines and the
// cut-offs (how many cores is "enough") are made up for the prototype.

export type GpuFact = 'yes' | 'no' | 'unknown';

export interface Machine {
  id: 'mini' | 'gaming' | 'vps';
  name: string;
  cores: number;
  ramGb: number;
  gpu: GpuFact;
  model: string;
  hosted: boolean;
  replySec: number;
  tracks: number;
  taggedPct: number;
}

export const MACHINES: readonly Machine[] = [
  { id: 'mini', name: 'Mini PC', cores: 4, ramGb: 16, gpu: 'unknown', model: 'Small local model (8B)', hosted: false, replySec: 21, tracks: 8412, taggedPct: 34 },
  { id: 'gaming', name: 'GPU PC', cores: 12, ramGb: 32, gpu: 'yes', model: 'Local model (14B)', hosted: false, replySec: 2.1, tracks: 21300, taggedPct: 92 },
  { id: 'vps', name: 'Small server', cores: 2, ramGb: 4, gpu: 'unknown', model: 'Hosted model, paid per use', hosted: true, replySec: 3.2, tracks: 2950, taggedPct: 0 },
];

export type RigPart = 'brain' | 'crate' | 'mix' | 'voice' | 'extras';
export interface Fact { part: RigPart; label: string; value: string; guess?: boolean }

export function facts(m: Machine, gpuAnswer?: string): Fact[] {
  const gpu = m.gpu === 'yes' ? 'Yes, your model runs on it'
    : gpuAnswer === 'yes' ? 'Yes, you told me'
    : gpuAnswer === 'no' ? 'No, you told me'
    : 'Can’t tell from here';
  return [
    { part: 'brain', label: 'Model', value: m.model },
    { part: 'brain', label: 'Usual reply', value: `${m.replySec} seconds` },
    { part: 'crate', label: 'Library', value: `${m.tracks.toLocaleString('en-GB')} songs, ${m.taggedPct}% mood-tagged` },
    { part: 'mix', label: 'Transitions', value: 'Plain crossfade' },
    { part: 'voice', label: 'Voice', value: 'Piper' },
    { part: 'extras', label: 'Machine', value: `${m.cores} cores, ${m.ramGb} GB memory` },
    { part: 'extras', label: 'Analyzer', value: 'Standard version' },
    { part: 'extras', label: 'Graphics card', value: gpu, guess: m.gpu !== 'yes' && !gpuAnswer },
  ];
}

export type QuestionId = 'gpu' | 'listeners' | 'talk' | 'spend' | 'mix' | 'share';
export type Answers = Partial<Record<QuestionId, string>>;

export interface Option { value: string; title: string; body: string; says: string; clip?: ClipId }
export interface Question { id: QuestionId; part: RigPart; ask: string; short: string; help: string; options: Option[] }
export type ClipId = 'talk-low' | 'talk-mid' | 'talk-high' | 'mix-plain' | 'mix-dj' | 'mix-stems' | 'voice-piper' | 'voice-kokoro' | 'bed-off' | 'bed-on';

const QUESTIONS: readonly Question[] = [
  {
    id: 'gpu', part: 'extras', short: 'Graphics card', ask: 'Is there an NVIDIA graphics card in this machine?',
    help: 'I can’t see one from in here. It decides how much heavy work I can suggest.',
    options: [
      { value: 'yes', title: 'Yes', body: 'NVIDIA, from the last few years.', says: 'Lovely. That opens a few doors.' },
      { value: 'no', title: 'No, or not sure', body: 'Most mini PCs, NAS boxes and servers.', says: 'No bother. Plenty works without one.' },
    ],
  },
  {
    id: 'listeners', part: 'mix', short: 'Listeners', ask: 'Who listens to this station?',
    help: 'It changes what should be locked, and what can rest when nobody is in.',
    options: [
      { value: 'me', title: 'Just me', body: 'It can rest when I’m not listening.', says: 'A station for one. The best kind.' },
      { value: 'family', title: 'Family and friends', body: 'People I know, and nobody else.', says: 'Nice. We’ll put a lock on the door.' },
      { value: 'public', title: 'Anyone', body: 'The address is out there.', says: 'Big room. Let’s keep it tidy.' },
    ],
  },
  {
    id: 'talk', part: 'voice', short: 'DJ talk', ask: 'How much should the DJ talk?',
    help: 'Press play to hear each one.',
    options: [
      { value: 'low', title: 'Hardly at all', body: 'A few words, now and again.', says: 'Less is more. Got it.', clip: 'talk-low' },
      { value: 'mid', title: 'Now and then', body: 'A line or two between some songs.', says: 'The sweet spot.', clip: 'talk-mid' },
      { value: 'high', title: 'Like a real presenter', body: 'Stories, the weather, the lot.', says: 'Oh, we’ve got a talker.', clip: 'talk-high' },
    ],
  },
  {
    id: 'mix', part: 'mix', short: 'Mixing', ask: 'How should one song become the next?',
    help: 'Press play to hear each one. The songs are made up.',
    options: [
      { value: 'plain', title: 'Simple fades', body: 'One goes down, the next comes up.', says: 'Clean and honest.', clip: 'mix-plain' },
      { value: 'dj', title: 'DJ moves', body: 'The DJ picks a move to suit the songs.', says: 'Now we’re talking.', clip: 'mix-dj' },
      { value: 'stems', title: 'Full mix', body: 'Drums, bass and vocals swap one at a time.', says: 'Ooh. That one needs some muscle.', clip: 'mix-stems' },
    ],
  },
  {
    id: 'spend', part: 'brain', short: 'AI spending', ask: 'Are you happy to pay for AI?',
    help: 'Nothing here buys anything. It decides what I hold back.',
    options: [
      { value: 'free', title: 'No, keep it free', body: 'Or as close to it as we can.', says: 'Wallet stays shut.' },
      { value: 'some', title: 'A little', body: 'With a limit I can see.', says: 'We’ll put a cap on it.' },
      { value: 'open', title: 'Yes, if it’s better', body: 'Quality comes first.', says: 'Music to my ears.' },
    ],
  },
  {
    id: 'share', part: 'extras', short: 'This machine', ask: 'Does this machine do other jobs too?',
    help: 'If it does, I’ll keep the heavy work for quiet hours.',
    options: [
      { value: 'shared', title: 'Yes, it’s busy', body: 'Films, files, games, work.', says: 'I’ll tread lightly.' },
      { value: 'own', title: 'No, it’s all yours', body: 'The station can use what it needs.', says: 'The whole booth to myself!' },
    ],
  },
];

export const questionsFor = (m: Machine): Question[] => QUESTIONS.filter(q => q.id !== 'gpu' || m.gpu === 'unknown');

/** What a skipped question counts as: the choice that changes least. */
const UNSURE: Required<Answers> = { gpu: 'no', listeners: 'family', talk: 'mid', mix: 'plain', spend: 'some', share: 'shared' };

export interface Suggestion {
  id: string;
  title: string;
  /** What it does for them, then which fact or answer it came from. */
  what: string;
  because: string;
  where: string;
  from: string;
  to: string;
  costs: string[];
  restart?: boolean;
  hear?: 'voice' | 'beds' | 'stems';
}

/** Something a button in the browser can't do. */
export interface HandJob {
  id: string;
  title: string;
  what: string;
  because: string;
  steps: string;
  command?: string;
  /** What "Check again" finds the first time, then once it's done. */
  notYet: string;
  found: string;
  unlocks?: Suggestion;
}

export interface Plan {
  ready: Suggestion[];
  hands: HandJob[];
  held: { title: string; why: string }[];
  already: { title: string; why: string }[];
}

export function plan(m: Machine, given: Answers): Plan {
  const a = { ...UNSURE, ...given };
  const gpu = m.gpu === 'yes' || a.gpu === 'yes';
  const roomy = m.cores >= 4 && m.ramGb >= 8;
  const ready: Suggestion[] = [];
  const hands: HandJob[] = [];
  const held: Plan['held'] = [];
  const already: Plan['already'] = [];
  const need = (s: Suggestion) => ready.push(s);

  // ── voice ──
  if (roomy) {
    need({
      id: 'kokoro', title: 'A warmer voice', hear: 'voice',
      what: 'Swaps the quick, slightly robotic voice for a more natural one.',
      because: `${m.cores} cores is enough to run it without a graphics card.`,
      where: 'Settings → TTS voice → Engine', from: 'Piper', to: 'Kokoro', costs: ['A bit more CPU when he speaks'],
    });
  } else {
    held.push({ title: 'A warmer voice (Kokoro)', why: `With ${m.cores} cores his lines could arrive late. Piper is the quick one, so keep it.` });
  }
  if (a.talk === 'low') {
    need({
      id: 'freq', title: 'A quieter DJ', what: 'He talks every 8 to 20 songs instead of every 1 to 9.',
      because: 'You said hardly at all.', where: 'Personas → Behaviour → Talk frequency', from: 'Moderate', to: 'Quiet',
      costs: [m.hosted ? 'Saves tokens' : 'Saves model time'],
    });
    need({
      id: 'between', title: 'Never talk over a song', what: 'Time checks and idents wait for the gap between songs.',
      because: 'You said hardly at all.', where: 'Settings → DJ behaviour → Talk placement', from: 'Off', to: 'On', costs: ['A time check can be a few minutes late'],
    });
  } else if (a.talk === 'high') {
    need({
      id: 'freq', title: 'A chattier DJ', what: 'He talks every 1 to 5 songs instead of every 1 to 9.',
      because: 'You asked for a real presenter.', where: 'Personas → Behaviour → Talk frequency', from: 'Moderate', to: 'Chatty',
      costs: [m.hosted ? 'Uses more tokens' : 'More model time'],
    });
    need({
      id: 'beds', title: 'Music under long links', hear: 'beds', what: 'Plays a soft instrumental behind him when he talks for more than 12 seconds.',
      because: 'Presenters who tell stories sound bare without one.', where: 'Imaging → Beds', from: 'Off', to: 'On', costs: ['No extra cost'],
    });
  } else {
    already.push({ title: 'How often the DJ talks', why: 'Moderate is what you described.' });
  }

  // ── mixing ──
  if (a.mix !== 'plain') {
    need({
      id: 'djmode', title: 'Real DJ moves', what: 'The DJ picks sweeps, blends and echoes to suit each pair of songs.',
      because: a.talk === 'low' ? 'You chose more than simple fades. One catch: it also makes him talk a step more often.' : 'You chose more than simple fades.',
      where: 'Personas → DJ mode', from: 'Off', to: 'On', costs: ['He talks one step more often'],
    });
  } else {
    already.push({ title: 'Simple, even fades', why: 'Your crossfade already keeps the level steady.' });
  }
  const stems: Suggestion = {
    id: 'stems', title: 'Stem mixes', hear: 'stems', what: 'Drums, bass and vocals change hands one at a time.',
    because: 'You asked for the full mix, and the full analyzer makes it possible.',
    where: 'Settings → Stems', from: 'Off', to: 'On, with beat grids', costs: [gpu ? 'Graphics card work before each mix' : 'Heavy CPU before each mix'],
  };
  if (a.mix === 'stems') {
    if (gpu) {
      hands.push({
        id: 'analyzer', title: 'Use your graphics card for the analyzer', unlocks: stems,
        what: 'Splits songs into parts quickly. Stem mixes need it.',
        because: m.gpu === 'yes' ? 'Your model already runs on a graphics card, so there’s one to use.' : 'You told me there’s a graphics card.',
        steps: 'This swaps a container, so it has to be done on the machine. It needs the NVIDIA driver and Container Toolkit. From your SUB/WAVE folder:',
        command: 'docker compose -f docker-compose.yml -f docker-compose.analyzer-gpu.yml up -d',
        notYet: 'Still seeing the standard analyzer. A new one can take a few minutes to download.', found: 'There it is. Full analyzer, on the graphics card.',
      });
    } else if (roomy) {
      hands.push({
        id: 'analyzer', title: 'Switch to the full analyzer', unlocks: stems,
        what: 'Lets the station split songs into parts. Stem mixes need it.',
        because: 'It works without a graphics card, only slower. Some pairs won’t be ready in time and get a normal fade.',
        steps: 'This swaps a container, so it has to be done on the machine. Add the line to .env, then restart the analyzer:',
        command: 'echo "ANALYZER_HEAVY=1" >> .env\ndocker compose up -d --pull always analyzer',
        notYet: 'Still seeing the standard analyzer. A new one can take a few minutes to download.', found: 'There it is. The full analyzer.',
      });
    } else {
      held.push({ title: 'Stem mixes', why: `Splitting songs is heavy work, and ${m.cores} cores with ${m.ramGb} GB can’t keep up. DJ moves get you closest.` });
    }
  }

  // ── brain ──
  if (!m.hosted && m.replySec > 10) {
    need({
      id: 'shortlist', title: 'Quicker song picks', what: 'The station finds good candidates itself and asks your model once, instead of several times.',
      because: `Your model takes about ${m.replySec} seconds to answer.`, where: 'Settings → Music selection → Track selection', from: 'Agentic Tools', to: 'Track Shortlist', costs: ['Less model time'],
    });
  } else {
    already.push({ title: 'How songs are picked', why: `Your model answers in ${m.replySec} seconds, fast enough to search the library itself.` });
  }
  if (m.hosted && a.spend !== 'open') {
    need({
      id: 'cap', title: 'A daily spending limit', what: 'When it’s reached the DJ goes quiet and the music carries on.',
      because: a.spend === 'free' ? 'Your model is paid per use and you’d rather not pay.' : 'You wanted a limit you can see.',
      where: 'Settings → LLM provider → Daily token budget', from: 'No limit', to: a.spend === 'free' ? '100,000 tokens' : '300,000 tokens', costs: ['Saves money'],
    });
  }
  if ((m.hosted && a.spend !== 'open') || a.share === 'shared' || a.listeners === 'me') {
    need({
      id: 'pause', title: 'Rest when nobody’s in', what: 'The DJ stops picking and writing when there are no listeners, and wakes when someone tunes in.',
      because: a.listeners === 'me' ? 'It’s only you, so an empty room is common.' : m.hosted ? 'No sense paying for an empty room.' : 'This machine has other jobs.',
      where: 'Settings → LLM provider → Pause DJ when empty', from: 'Off', to: 'On', costs: [m.hosted ? 'Saves tokens' : 'Saves model time'],
    });
  }

  // ── crate ──
  if (m.taggedPct < 90) {
    if (m.hosted && a.spend === 'free') {
      held.push({ title: 'Tag your library overnight', why: `It would match songs to the mood of the day, but ${m.tracks.toLocaleString('en-GB')} songs on a paid model isn’t free.` });
    } else {
      need({
        id: 'tagger', title: 'Tag your library overnight', what: 'Learns the mood of every song, so picks suit the hour and the weather.',
        because: m.taggedPct ? `Only ${m.taggedPct}% of your songs have a mood so far.` : 'None of your songs have a mood yet.',
        where: 'Library → Scheduled tagging', from: 'Off', to: 'Every day at 02:30', costs: [m.hosted ? 'Uses tokens until it’s done' : 'Busy nights at first'],
      });
    }
  } else {
    already.push({ title: 'Mood tags', why: `${m.taggedPct}% of your library has them.` });
  }

  // ── extras ──
  if (a.share === 'shared') {
    need({
      id: 'quiet', title: 'Heavy work in quiet hours', what: 'Studies your songs only when nobody is listening.',
      because: 'This machine has other jobs.', where: 'Settings → Library tagger', from: 'Any time', to: 'Only when empty', costs: ['New songs take longer to be ready'],
    });
  }
  need({
    id: 'backup', title: 'Weekly backup', what: 'Keeps a copy of your settings, presenters and tags.',
    because: 'You’ve just spent time setting this up.', where: 'Settings → Backup', from: 'Off', to: 'Weekly', costs: ['A little disk space'],
  });
  if (a.listeners === 'family') {
    hands.push({
      id: 'lock', title: 'Put a password on the player', what: 'Only people with the password can open your station’s page.',
      because: 'You said family and friends only.', steps: 'You choose the password, so this one’s yours: Settings → Station → Privacy → Private player.',
      notYet: 'No password yet. No rush.', found: 'Locked. Only your people can get in.',
    });
  }
  if (a.listeners === 'public') {
    if (roomy) {
      need({
        id: 'opus', title: 'A lighter stream', restart: true, what: 'Browsers that can use it get half the data. Everyone else keeps the normal stream.',
        because: 'Anyone can tune in, and some will be on phones.', where: 'Settings → Broadcast & mixer → Opus stream', from: 'Off', to: 'On, 96 kbps', costs: ['Steady CPU, all day'],
      });
    } else {
      held.push({ title: 'A lighter stream (Opus)', why: `Every extra stream is work all day long, and you have ${m.cores} cores.` });
    }
    already.push({ title: 'Request limits', why: 'Strangers can’t flood the request line: 8 an hour each.' });
  }
  held.push({ title: 'Recording every show', why: 'It takes about 1.4 GB a day and steady CPU. Turn it on if you want to listen back.' });
  already.push({ title: 'Lyrics, heart button, silence trimming', why: 'On since you installed.' });
  return { ready, hands, held, already };
}
