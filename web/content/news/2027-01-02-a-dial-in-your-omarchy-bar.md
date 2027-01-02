---
title: A dial in your Omarchy bar
date: 2027-01-02
category: Feature
author: The SUB/WAVE desk
excerpt: The SUB/WAVE plugin for Omarchy is now a radio dial. Tune across live stations from the bar, get the desktop app in one press, and put a station of your own on the air from the same computer.
---

If you run [Omarchy](https://omarchy.org), the Linux desktop built on Arch and Hyprland, there's now a radio in your bar. Click the SUB/WAVE sunburst and a dial opens over your desktop, with a fixed needle and a band of live stations sliding past it.

Each station is a peak on the band, and the more people are listening, the taller it stands. Above the band you see what the station under the needle is playing: the cover, the track, the show and the DJ.

![The dial tuned to the SUB/WAVE station: an album cover, the track Grey Roses by Dazie Mae, the show and its DJ, and a tuning band of stations with the needle lit red](/screenshots/omarchy/dial.webp)

## Add it

You need Omarchy 4. Run this in a terminal:

```bash
omarchy plugin add https://github.com/getsubwave/omarchy-subwave.git --enable
```

If you already have the plugin, update it and restart the shell, or the bar can keep running the old one:

```bash
omarchy plugin update getsubwave.radio
omarchy restart shell
```

## Get the app from the bar

The first time you open the dial, the needle rests on **Get the app**. Press Enter and a terminal opens, asks first, then installs the SUB/WAVE desktop app with pacman. The app is built for x86-64 computers.

![The dial on a new computer: a picture of the SUB/WAVE app, the title Get the SUB/WAVE app, and a tuning band with Get the app, Start your own, Listen and Add yours](/screenshots/omarchy/get-the-app.webp)

Once the app is open, the bar is its remote: it shows the track, plays and pauses it, and turns it up and down.

You can also listen without the app. Tune to **Listen** and stations play right in the bar.

## Start your own station

Tune to **Start your own** and press Enter to open the app. From there it can install a whole station on this computer. It brings its own engine, so there's no Docker to set up. The first download is about 6 GB.

Your station needs music and a language model. Connect Navidrome, Jellyfin or Plex, or use the demo library to hear it first.

## What the clicks do

On the sunburst in the bar:

- **Click** opens the dial. Arrow keys tune it, and typing finds a station.
- **Right-click** turns the radio on or off. On takes you back to your last station, live.
- **Middle-click** opens the app.
- **Scroll** turns the volume up or down.

Right-click and middle-click did something else in the last version, so your fingers may need a day.

The [Omarchy setup page](/setup/omarchy) has every step with pictures. If something doesn't work, tell us in [Discord](/community) or [open an issue](https://github.com/getsubwave/omarchy-subwave/issues).
