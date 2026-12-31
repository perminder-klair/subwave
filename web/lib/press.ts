// The press kit at /press: every word, picture, clip and film on the page.
// Plain data, so press.test.ts can check it against public/ and the page stays
// layout only.
//
// Two copies of each asset exist on purpose. This app ships in every station's
// image, so public/press-kit/ holds only small previews. The full-size files are
// assets on a GitHub release of their own (PRESS_RELEASE_TAG), next to a zip of
// everything but the films. Changing a full-size file means a new tag here, so
// a link printed in an article never changes what it points at.

export const PRESS_RELEASE_TAG = 'press-kit-v1';
export const PRESS_EMAIL = 'hello@getsubwave.com';

/** A full-size file on the press kit's release. */
export function pressFile(name: string): string {
  return `https://github.com/perminder-klair/subwave/releases/download/${PRESS_RELEASE_TAG}/${name}`;
}

/** Logos, cards, screenshots and the clip. The films are too big to bundle. */
export const PRESS_ZIP = 'subwave-press-kit.zip';

export interface Blurb {
  label: string;
  /** Paragraphs, copied with a blank line between them. */
  text: string[];
}

export const BLURBS: Blurb[] = [
  {
    label: 'One line',
    text: [
      'SUB/WAVE is free, open-source software that turns your own music library into a live radio station with an AI DJ.',
    ],
  },
  {
    label: '50 words',
    text: [
      'SUB/WAVE turns a music library you already own into a live internet radio station. An AI DJ picks the songs, talks between them and takes requests in plain language. Everyone hears the same broadcast at the same time, and listeners can’t skip. It’s free, open source and runs on your own computer.',
    ],
  },
  {
    label: '150 words',
    text: [
      'SUB/WAVE is open-source software for running a personal internet radio station. It plays music its owner already has, from Navidrome, Jellyfin, Plex or a plain folder, and puts an AI DJ behind the desk. The DJ picks each track, mixes into it and talks between songs: introductions, station idents, the time, the weather. Listeners can ask for something in their own words, such as “something for late-night driving”, and the DJ fits it in.',
      'It’s radio, not a playlist. There is one stream, everyone hears the same broadcast, and listeners have no skip button. The owner chooses the language model and the voice, writes the DJ’s personality and sets the weekly schedule. Both the model and the voice can run on their own hardware. People listen in a browser, in the phone and desktop apps, or on anything that plays an internet radio stream. SUB/WAVE is free under the MIT licence.',
    ],
  },
];

// The line is the demo station's own: its DJ wrote it and aired it at 19:04 UTC
// on 25 December 2026. The station's recording can't be shared, because the
// licences of the songs around it aren't ours to give, so the line was voiced
// again and played between two songs made for our films, through SUB/WAVE's own
// mixer. The page says so; keep that true if the clip is ever replaced.
export const CLIP = {
  preview: '/press-kit/audio/dj-break.mp3',
  seconds: 43,
  line: 'SUB/WAVE will never be a big room, but it’s a very good small one, and it’s still open when everybody else has locked up.',
  credit:
    'Written on air by Nova, the AI DJ on our demo station, on 25 December 2026. For this clip we voiced the line again with ElevenLabs and ran it through SUB/WAVE’s own mixer, between two songs made for our films: “Burn It Down” and “Sodium Lights”.',
  files: [
    { label: 'MP3', name: 'subwave-dj-break.mp3' },
    { label: 'WAV', name: 'subwave-dj-break.wav' },
  ],
} as const;

export interface Logo {
  name: string;
  use: string;
  /** Basename in public/press-kit/logo/ (.svg) and on the release (.svg, .png). */
  file: string;
  /** The ground it is shown on, and made for. */
  ground: 'paper' | 'ink';
  width: number;
  height: number;
}

export const LOGOS: Logo[] = [
  { name: 'Masthead', use: 'First choice. It carries its own background.', file: 'subwave-masthead', ground: 'paper', width: 1580, height: 306 },
  { name: 'Wordmark, dark', use: 'On white and light backgrounds.', file: 'subwave-wordmark-ink', ground: 'paper', width: 1460, height: 226 },
  { name: 'Wordmark, light', use: 'On black and dark backgrounds.', file: 'subwave-wordmark-cream', ground: 'ink', width: 1460, height: 226 },
  { name: 'Mark', use: 'Icons, avatars and small spaces.', file: 'subwave-mark', ground: 'paper', width: 100, height: 100 },
  { name: 'Mark, one colour', use: 'Print and engraving.', file: 'subwave-mark-mono', ground: 'paper', width: 100, height: 100 },
];

export interface Card {
  name: string;
  /** Basename in public/press-kit/cards/. */
  id: string;
  alt: string;
}

export const CARDS: Card[] = [
  { name: 'Dial', id: 'dial', alt: 'The SUB/WAVE logo over an FM dial with a red needle, and the words: One stream, an LLM behind the desk, and a music library that already belongs to you.' },
  { name: 'Masthead', id: 'masthead', alt: 'The words: The radio station with a DJ who never sleeps.' },
  { name: 'On air', id: 'onair', alt: 'A red On Air sign and a waveform on black, with the words: It’s radio, not a playlist.' },
];

export interface Shot {
  /** Basename in public/press-kit/shots/ (.webp) and on the release (.png). */
  id: string;
  name: string;
  caption: string;
  width: number;
  height: number;
}

export const SHOTS: Shot[] = [
  { id: 'player-classic', name: 'The player', caption: 'The Classic skin: what’s on, what the DJ just said, and a button to ask for a song.', width: 1200, height: 750 },
  { id: 'player-platter', name: 'Platter', caption: 'The same station as one big record. Eight skins ship with the player.', width: 1200, height: 750 },
  { id: 'player-unit', name: 'Unit SW-9', caption: 'The same station as a tabletop receiver.', width: 1200, height: 750 },
  { id: 'player-glass', name: 'Glass', caption: 'One big lens over the song’s cover and title.', width: 1200, height: 750 },
  { id: 'observatory', name: 'Observatory', caption: 'Every track in the library, mapped by how it sounds.', width: 1200, height: 900 },
  { id: 'admin-schedule', name: 'Schedule', caption: 'The week, programmed show by show.', width: 1200, height: 900 },
  { id: 'studio-desk', name: 'Studio', caption: 'The desk for running a station by hand, inside the apps.', width: 1200, height: 750 },
  { id: 'app-phone', name: 'On the phone', caption: 'The iPhone and Android app.', width: 640, height: 1416 },
];

export interface Film {
  title: string;
  about: string;
  seconds: number;
  /** Where the page plays it from, and its poster. */
  preview: string;
  poster: string;
  /** Release files are `<file>-16x9.mp4` and, where there is a tall cut, `<file>-9x16.mp4`. */
  file: string;
  tall: boolean;
}

const film = (id: string, title: string, seconds: number, about: string, own: Partial<Film> = {}): Film => ({
  title,
  about,
  seconds,
  preview: `/press-kit/video/${id}.mp4`,
  poster: `/press-kit/video/${id}.webp`,
  file: `subwave-${id}`,
  tall: true,
  ...own,
});

/** A film its dispatch already put on the site plays from there. */
const onSite = (name: string) => ({ preview: `/video/${name}.mp4`, poster: `/video/${name}.webp` });

// The first is the page's lead, the next two sit side by side and the rest go in
// threes. "Dress up your radio" is left out: the source of its music isn't on
// record, so it can't be offered for reuse.
export const FILMS: Film[] = [
  film('the-back-seat', 'The Back Seat', 30, 'Two people, one car radio and a whole life together. They never touch the dial.'),
  film('nobody-asked-it-to', 'Nobody Asked It To', 20, 'It’s 3:07 in the morning, and the cables behind a home server start to tango.'),
  film('no-rewind', 'No Rewind', 15, 'A camcorder tape from 1985 meets a radio that only plays forward.'),
  film('night-run', 'Night Run', 38, 'A driver asks for a late-night song, and it comes on everywhere at once.'),
  film('the-swap', 'The Swap', 15, 'One song becomes another, a part at a time, and the beat carries on.'),
  film('zero-point-nine-seconds', '0.9 Seconds', 15, 'One finger on the skip button, filmed very close. Only the person running the station gets one.'),
  film('take-the-desk', 'Take the Desk', 54, 'A station’s owner is out for the night, so a friend takes over from their kitchen.', { preview: '/video/take-the-desk.mp4' }),
  film('sing-along', 'Sing Along', 34, 'The words light up on the player as they’re sung.', onSite('sing-along-with-the-station')),
  film('on-air-in-five-steps', 'On Air in Five Steps', 41, 'A cut-paper artist switches on her computer, makes a DJ and puts a station on the air.'),
  film('one-line-every-voice', 'One Line, Every Voice', 34, 'One sentence from the DJ, passed from voice to voice along the dial.'),
  film('dubplate', 'Dubplate', 15, 'An unreleased track is cut into red lacquer, then goes on the air.', { tall: false }),
  film('put-your-ear-to-the-glass', 'Put Your Ear to the Glass', 14, 'A drop of glass lands on the player, and the music comes into focus.', { ...onSite('put-your-ear-to-the-glass'), tall: false }),
];
