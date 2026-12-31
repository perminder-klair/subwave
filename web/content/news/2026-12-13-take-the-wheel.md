---
title: Take the wheel
date: 2026-12-13
category: Release
author: The SUB/WAVE desk
excerpt: SUB/WAVE 1.36 lets you run the station yourself. Switch the DJ to Manual, edit the queue, choose how two tracks meet, and find what to play next in a Library that now browses by album, artist and mix.
---

Until now, the AI DJ ran the station and you steered it. You could request a track, nudge the mood or skip something you didn't like, but every choice still went through the DJ.

SUB/WAVE 1.36 lets you drive. You can take the station over for an hour, hand it back, and pick up where the DJ left off. Everything below is on the **Dash** and in the **Library** once you update.

## Auto or Manual

The Dash has a new switch at the top: **Auto**, **Assist** and **Manual**.

- **Auto** is the station you know. The DJ picks the music, writes the links and talks on its schedule.
- **Manual** stops the DJ acting on its own. Nothing picks or talks by itself, so you choose every track and trigger every word. Your jingles, listener requests and the fallback playlist keep playing, so the station never goes quiet.
- **Assist** is reserved for a mode that's still to come. For now it runs as Manual and says so.

The mode is saved, so it survives a restart.

You don't have to remember to switch back. Once nothing you queued is playing or waiting, a clock starts, and after 10 minutes the station returns to Auto. The Dash counts it down ("Back to Auto in 4 min: queue a track to stay"), and anything you put on air resets it. You can change the wait under **DJ behaviour → Advanced → Back to Auto**, but you can't turn it off, because a station left in Manual overnight would play nothing but the fallback playlist.

## Edit the queue

The upcoming queue on the Dash can now be edited:

- **Play next** moves a track to the front.
- **Move** a track up or down the order.
- **Remove** one track, or **clear** everything that hasn't started.

Edits are safe when two people work on the station at once. Each edit names the version of the queue it was made against, so if the queue changed in the meantime (the DJ added a pick, someone else moved a track) your edit is refused and you see the queue as it is now. In Auto, the DJ's own picks keep their places.

Tracks you queue now air as yours: the History tab labels them as the operator's, not as listener requests, and the booth feed gets a line saying what you queued.

## Queue from the Library

The **Library** got the browsing it needed to make this work:

- **Albums** and **Artists** tabs.
- **Mixes**: pick a track and see what blends well after it, ranked by tempo and key. You get one row per recording, so five copies of the same song from different compilations don't crowd the list.
- **A waveform preview** of each track, drawn from the station's own loudness analysis rather than decoded on the spot.
- Liked and explicit flags on every row.

From any track you can queue that one song, the **whole album**, or **a set by the artist** in one press. Your never-play list still applies to a block, and if it holds a track back, the toast says so. If a block would run past the start of the next show, you get a warning, and the decision is yours.

## Choose how two tracks meet

The DJ already picks how each pair of tracks joins: a plain crossfade, or one of the mixer's moves (sweep, blend, dissolve, chop, washout, loop). The new **Seams** card on the Dash shows those joins for the next few tracks, in words, including the reason when a move was dropped.

Each join has an **In** and an **Out** side, and you can overrule either one: keep the DJ's choice, ask for a plain crossfade, or pick a move. You can do this a few tracks ahead, not only for the next one. If you then reorder the queue so the track follows something else, your request lapses and the card tells you why. A move you've switched off in the transition settings isn't offered.

## For consoles and scripts

Some of this release has no button in the web admin yet. It lives in the station's API, for remote controls and other consoles:

- **Voice drops.** Upload a recording of your own voice and it airs over the music like the DJ's speech, levelled to the same loudness, up to about 88 seconds. You can place a drop between two queued tracks, and do the same with a spoken line, a segment or a skill.
- **Fade out now** fades the music down in the mixer and moves to the next track.
- **Operator tokens** with scopes, so a console can control the station without holding the admin password. A new device can be paired with a short code instead of copying a token over.
- **Live mic.** Turn on **Live mic** under DJ behaviour, and a console paired with the `mic` scope can talk between tracks. The music holds at the next change while you speak, and the next track starts when you close the mic. If the console's audio stops or its connection drops, the station closes the mic itself and the music carries on.

Every press from a person, from the Dash or a console, writes one line in the booth feed, so you can always see what the DJ did and what someone else did.

## Also in 1.36

- **Ask Alexa for your station.** A self-hosted Alexa skill. It has [its own post](/news/ask-alexa-for-your-station).
- **`subwave tunnel`** sets up a Cloudflare Tunnel from the CLI, and `subwave status --json` and `subwave stop --yes` make the CLI easier to script. The macOS binaries are signed again, so macOS 27 runs them.
- **A show can close listener requests** while it's on, for the hour you want to play exactly what you planned.
- **Better years and genres.** SUB/WAVE can ask a MusicBrainz mirror for a song's original release year, and use Discogs genres and styles as an opt-in tag source.
- **LLM costs** on the stats page are now priced from the models.dev catalogue, so newer models show a price.
- **Voices.** Chatterbox has a CUDA image of its own, and a persona can send its language code to an OpenAI-compatible TTS server.
- **The DJ stays in its own language and name.** A line containing words from a writing system the presenter doesn't use is rewritten or dropped before it airs, and a DJ never introduces itself as another presenter on the station.
- **Fixes:** stuck cover art heals itself in the player and the Library; `/stream.flac` stays connected while the station is idle; a sound effect airs at its own level; the spoken time is counted from when a track is actually heard after a jingle; and requests by name stop searching once the exact recording is found.

The full list is in the [1.36.0 release notes](https://github.com/perminder-klair/subwave/releases/tag/v1.36.0). If you run your station in Manual for a while, tell us how it went in [Discord](/community) or on GitHub.
