---
title: Bring your crates
date: 2027-01-02
category: Feature
author: The SUB/WAVE desk
excerpt: The desktop Studio can open your Rekordbox playlists and show which tracks your station already has. In 0.22.0 it also works the other way, and saves a playlist's files to a folder on your computer.
---

If you DJ, you already have playlists: the warm-up, the peak-time one, the one for after everyone's gone home. They live in Rekordbox, and your station has never heard of them.

**CRATES** is a tab in the desktop Studio's Library that brings the two together. It arrived as a beta in 0.21.0. Version 0.22.0, out today, adds your station's own playlists and a way to take their files with you.

## From Rekordbox to the station

In Rekordbox, choose **File → Export Collection in xml format**. Then open that file in CRATES. Your folders and playlists appear on the left, as you arranged them.

Pick a playlist and the station looks for each track in its own library:

- **On the station:** it's there, and you can preview it or queue it on air.
- **Needs a look:** it might be there. Say your copy runs 3:18 and the station's runs 2:33. You see up to three candidates and why each one is in doubt, then press **Use this** or **None of these**.
- **Not on the station:** you don't have it there yet. **Copy missing list** gives you the artists and titles to go and find.

Once every doubtful track has an answer, press **Save**. The station gets a new playlist of the tracks it has, in your order. It never changes a playlist that's already there.

Your music stays on your computer. The station is sent titles, artists, albums and lengths, and your Rekordbox file is only read.

## From the station to a folder

This is the new part. Your station's own playlists now sit in CRATES too, so the tab is useful even if you've never opened Rekordbox.

Open one, press **Save files** and choose where they should go. You get a folder with the playlist's name and the original files inside, numbered in order:

```text
Warm up/
  01 Bicep - Atlas.flac
  02 Bonobo - Kerala.flac
  03 Four Tet - Baby.mp3
```

Put it on a USB stick, or load it into your DJ software. It works for a Rekordbox playlist as well, with the tracks your station has.

You can carry on using the Studio while it saves. It never replaces a file that's already in the folder, and if you stop halfway, saving again picks up where it left off. At the end it lists anything it couldn't save, and why.

## What you need

- **SUB/WAVE 0.22.0** for Mac, Windows or Linux, from the [download page](/download). The Studio is free for 7 days, then takes a one-time licence.
- **Admin access to the station.** If you paired with a code that didn't include `admin`, make a new one under **Connect → Access** in the web admin.
- **For Rekordbox playlists, a station newer than 1.41.0.** Until you update, CRATES tells you the station is too old to match tracks. Your station's own playlists and **Save files** don't need the update.

Save files isn't available on stations we host for you.

## Still a beta

CRATES brings over the list of tracks, not your cue points or beat grids. It reads Rekordbox only for now, and Serato is planned.

We also haven't tried it on a working DJ's full Rekordbox 7 collection. If you have one, open it and tell us in [Discord](/community) what it got wrong.

## Also in 0.22.0

- **Linux downloads:** when there's a new version, **DOWNLOAD** now fetches the kind of file you installed. It used to fetch the `.tar.gz` for everyone. If you have the `.deb`, `.rpm` or AppImage of 0.21.0 or earlier, get this version from the download page yourself, because your copy still has the old button.
- **Sleep:** your computer can go to sleep again after you tune out.
- **Less work:** the app asks less of your station, and does less while its window is hidden.
