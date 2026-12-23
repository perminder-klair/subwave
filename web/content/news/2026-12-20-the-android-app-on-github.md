---
title: The Android app, straight from GitHub
date: 2026-12-20
category: Announcement
author: The SUB/WAVE desk
excerpt: Google Play is still reviewing the Android update with Android Auto in it, and people have been asking for it. So SUB/WAVE 1.9.0 for Android is now a download on GitHub too, Android Auto included.
---

The next Android update of the SUB/WAVE app brings Android Auto: your station on the car's screen, with its stations listed to pick from. It has been waiting on Google Play's review for days, and a few of you have asked whether there's another way to get it.

There is. **SUB/WAVE 1.9.0 for Android is on GitHub**, as an APK you install yourself:

**[Download the latest release](https://github.com/getsubwave/app/releases/latest)**

It's the same app that's waiting on Play, built from the same code and signed with our release key. The release page lists the file's SHA-256 and the signing certificate's fingerprint if you want to check what you downloaded.

## Installing it

1. On your phone, open the release page and download the `.apk` file.
2. Open it. Android asks once to allow installs from your browser or file manager; allow it, then tap **Install**.
3. Open SUB/WAVE. It starts on the public station, and you can add your own by its address as before.

**If you already have SUB/WAVE from Google Play**, uninstall it first. Play's copy and this one are signed by different keys, so Android won't let one update the other. Uninstalling forgets your saved stations and their passwords, so note your stations' addresses before you do.

## Showing it in Android Auto

Android Auto only lists apps installed from Google Play, unless you tell it otherwise. To see SUB/WAVE in the car:

1. On your phone, open **Settings → Connected devices → Connection preferences → Android Auto** (or search Settings for "Android Auto").
2. Scroll to the bottom and tap **Version** ten times, until it says developer settings are on.
3. Open the **⋮** menu at the top, choose **Developer settings**, and tick **Unknown sources**.
4. Connect to the car again. SUB/WAVE appears among your media apps.

## Updates

Small fixes reach the GitHub version by themselves, the same way they reach the Play version: the app picks them up in the background and uses them the next time it starts.

A bigger update, one that changes the app itself rather than its screens, comes as a new APK on GitHub. Nothing in the app tells you about it, so if you want to hear about the next one, open [the repository](https://github.com/getsubwave/app), choose **Watch → Custom**, and tick **Releases**.

## When Play catches up

Once Google approves the update, you can stay on the GitHub version or go back to Play. Going back means uninstalling this one first, for the same reason as above, and adding your stations again.

If something doesn't work, or Android Auto still won't show the app, tell us in [Discord](/community) or [open an issue](https://github.com/getsubwave/app/issues).
