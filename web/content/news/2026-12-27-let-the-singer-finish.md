---
title: Let the singer finish
date: 2026-12-27
category: Release
version: v1.40.0
author: The SUB/WAVE desk
excerpt: SUB/WAVE 1.40 mixes songs by drums, bass and vocals, so one singer can finish the line before the next begins. It also reads tempo better, keeps its own playlists and gives you a button to stop the DJ mid-sentence.
---

We checked 22 of our own song changes to see when the second singer came in. Only twice did they start within a beat of the first one finishing. The mix lined up the beats and never asked who was singing.

SUB/WAVE 1.40 listens for that. Most of this release is about what happens between two songs, and the rest is on the Dash, in the Library and in the player.

In the film, a band acts out the station's mixing moves exactly as they're named. In the stem mix, four players swap songs one at a time: drums, bass, everything else, then the voice.

<video controls playsinline preload="metadata" poster="/video/let-the-singer-finish.webp" aria-label="A 36-second animated film. A band with a drum, a speaker, a piano and a microphone for heads plays in red. A giant broom sweeps in a second song, printed in blue, and karate chops cut back to the first. In the stem mix, a giant gloved hand swaps the band's red heads for blue ones, one at a time. The DJ speaks and the band ducks, the picture is scratched like a record, and a wave washes everyone away. An ink drop lands, both bands play together, and it ends on the SUB/WAVE name and getsubwave.com">
  <source src="/video/let-the-singer-finish.mp4" type="video/mp4">
</video>

## Turn on Stem mixes

A stem is one part of a song: the drums, the bass, the vocals or everything else. With Stem mixes on, the station matches the tempo of two songs and hands over a part at a time. When it can read the vocals clearly, the first singer finishes the line, the next song comes up underneath, and the new singer and bass arrive together.

It's off until you ask for it, and it needs the heavy analyzer. If you don't run that yet, add this line to your `.env`:

```ini
ANALYZER_HEAVY=1
```

Then recreate the analyzer:

```bash
docker compose up -d analyzer
```

On the all-in-one Unraid container, switch to the `subwave-aio-heavy` image instead.

Then, in the admin:

1. Open **Settings → Stems** and switch **Stem mixes** on. If it asks to turn on beat grids, say yes, because the mixes need them.
2. Open the persona who'll be on air and turn on **DJ mode**. You can play a short demo of each move there first.

Some pairs won't suit a stem mix, and those get the normal transition. **Library → Stems** has a demo, and lists anything that's stopping the mixes on your station.

## Check your tempos

The station used to work out a song's BPM from its opening. It now uses the whole recording. We compared 816 songs with Rekordbox, and readings within 2% went from 59.9% to 81.3%.

To update the songs you already have, open **Library → Tidy up → BPM Analysis**. **Preview BPM** shows the changes without saving them, and **Scan & Upgrade BPM** saves them. You can undo a scan from **Scan History**.

## Keep playlists on the station

When you save a playlist you can now keep it on the station instead of your music server. It can hold songs from several libraries, it works with a plain folder of files, and it's still there if you change music source.

## In the booth

- **Stop speech** appears on the Dash while the DJ is talking. Press it and the voice fades out and the music comes back up.
- **The schedule** fits the whole week on the page, with undo, redo and **Copy a day**.
- **Skipping a song** no longer cuts off the news or weather being read over it.

## In the player

Press **F** in the Classic skin and the page clears, leaving the song on air as a spinning record. Platter is now one big record with grooves that follow how loud the song is. AXO-1 can play timed lyrics on its lid, and the fader on Unit SW-9 switches between levels, wave and lyrics.

## Before you update

Update the controller, analyzer and broadcast images together. `subwave update` does that for you, but an analyzer on another machine needs updating by hand.

The older Legacy stem blends are gone. If your station used them, it moves to Stem mixes and the admin shows a note about it.

The full list is in the [1.40.0 release notes](https://github.com/perminder-klair/subwave/releases/tag/v1.40.0). If you hear a pair that mixes badly, tell us which two songs in [Discord](/community).
