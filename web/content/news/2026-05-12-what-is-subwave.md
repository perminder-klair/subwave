---
title: What SUB/WAVE actually is
date: 2026-05-12
category: Spotlight
author: The SUB/WAVE desk
excerpt: One stream, one AI DJ, your own music. Everyone who tunes in hears the same broadcast at the same moment, like a real radio station rather than a playlist.
---

Most music apps give everyone their own private queue. SUB/WAVE does the opposite. It runs one live stream, and everyone listening hears the same thing at the same time. There's a DJ between the tracks. The DJ is an AI, and the music is your own library.

## The idea

It's a radio station for one person to run and anyone to tune into. You point it at your music, give the DJ a personality, and it goes on air. From then on it picks tracks, reads the odd line between songs, checks the weather, marks the hour. You don't build a playlist. You start a station and let it run.

## How it works

Four small pieces do the work:

- **Navidrome** holds your music.
- **An LLM** is the DJ's brain — it decides what plays next and what to say.
- **A text-to-speech voice** turns those lines into audio.
- **Liquidsoap and Icecast** mix it all into one stream and broadcast it.

That's the whole machine.

The DJ pulls from what you actually own, so the station sounds like your taste, not an algorithm's idea of it.

![The player: the show, mood and weather along the top, cover art beside the track title and artist, a line the DJ just read underneath, a panel rail on the right, and a waveform above the transport bar](/screenshots/news/listen.webp)

## Tune in

Open the player and hit play. The DJ [takes requests](/news/request-a-track), and the stream plays on [far more than a browser](/news/listen-anywhere). If you're setting up your own, the [setup guide](/setup) gets you on air in about ten minutes. Everything past the first three settings is configured from the [admin screen](/manual/admin): the DJ's [voice](/manual/voices), its personality, how chatty it is, the [look of the player](/manual/themes).

It's your station. It just happens to run itself.
