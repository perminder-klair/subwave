---
title: The station on your wrist
date: 2026-12-11
category: Release
author: The SUB/WAVE desk
excerpt: SUB/WAVE 1.8 for iPhone brings an Apple Watch app. See what's playing, heart a track, dictate a request, and play the station through your iPhone or straight from the watch.
---

SUB/WAVE 1.8 for iPhone is on the [App Store](https://apps.apple.com/app/id6778786696), and it comes with an Apple Watch app. It needs watchOS 11 or later.

## What the watch does

Open SUB/WAVE on the watch and you get the station's now playing, with the cover art. Tap the heart to like the track, or tap request and dictate a song. The watch reads your station over its own connection, so it shows what's on air even when the music is playing somewhere else.

Your saved stations come across from the iPhone, so you can switch between them from your wrist. Stations with a password or a Station login work too. Add the SUB/WAVE complication to a watch face and the app is one tap away.

## Two places to play

The watch can start the station in one of two places:

- **On your iPhone.** The watch asks the phone to tune in, the same way Siri does.
- **On the watch.** The watch plays the stream itself, out to AirPods or headphones paired with it. Good for a run.

If your AirPods are connected to the iPhone when you pick the watch, it stops and tells you to choose them in the watch's Control Center. Only that picker can move them over.

On a station that serves an AAC stream, the watch asks for it first, since it's the same sound in fewer bits on cellular. Otherwise it plays the MP3 stream.

## A fix for CarPlay

A couple of you told us in Discord that the car's Now Playing stopped updating once the phone locked. React Native runs its timers off the phone's display, and with the phone locked that display is off, so the station poll stopped with it. The timers keep running now, and the car's screen keeps up with the music.

If you try the watch with your own station, tell us how it went in the [discussion thread](https://github.com/perminder-klair/subwave/discussions/2543).
