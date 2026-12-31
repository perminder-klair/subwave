---
title: Ask Alexa for your station
date: 2026-12-13
category: Feature
author: The SUB/WAVE desk
excerpt: SUB/WAVE 1.36 can answer an Alexa skill you host yourself. Start the station on an Echo, ask what's playing, and request or dedicate a song by voice, with no Lambda and no catalogue listing.
---

After Siri and the Apple Watch, the Echo on the kitchen shelf was the obvious next place for the station. SUB/WAVE 1.36 can now answer an Alexa skill you host yourself, thanks to [Lakshay](https://github.com/geekylakshya), who built it.

Say "Alexa, start Subwave Radio" and the Echo plays your station's live stream, with Alexa reading back the station's name.

## What you can ask

Beyond start, pause, resume and stop, the skill knows the station:

- **What's on:** the song playing now, the last few tracks, what's coming up next, and the current show and its DJ.
- **Requests:** ask for a song by name, ask for more like this or another by the same artist, or dedicate a song to someone. Alexa asks for the song and the name in turn.
- **Your requests afterwards:** check where your request is, swap it for another song, or cancel it. When the station knows roughly when your song will air, Alexa can offer a reminder, if you give it permission.

Requests from Alexa go through the same queue and the same rules as requests from the web player, never-play list included.

You decide which of these listeners get. **Admin → Connect → Alexa** lists every capability in groups, and anything you switch off is refused. Pause, stop, help and cancel always work, so nobody gets stuck with a stream they can't stop.

## How it's built

This is a direct Alexa Custom Skill, not a listing in Alexa's radio catalogue. Alexa sends its requests to your station at `/api/alexa`, the station checks Amazon's signature and your Skill ID, and the Echo plays your public stream directly. You don't need an AWS Lambda function, a phone or a casting device.

That means a few requirements:

- The station has to be reachable over public HTTPS, with `SITE_URL` set to that address.
- Listener passwords must be off. An Echo can't type one, so SUB/WAVE won't turn Alexa on for a private station.
- One station deployment answers one skill.

The skill stays in your own Amazon developer account, in development, so it works on your Echo devices without going through Amazon's certification. The repo includes a template that generates the interaction model for English (US), English (India) and Hindi from your own settings. Nothing about your station is committed to it.

## Set it up

1. Create a Custom Skill in the Alexa Developer Console, with the invocation name **subwave radio** and the HTTPS endpoint `https://your-station/api/alexa`. Or let the template and the ASK CLI build it for you.
2. Copy its Skill ID into **Admin → Connect → Alexa**, pick which stream format the Echo should play, and turn the integration on.
3. Test it in the console's simulator or on an Echo signed in to the same Amazon account.

The [Alexa guide](https://github.com/perminder-klair/subwave/blob/main/docs/alexa-skill.md) has every step and the full list of intents, and the [template guide](https://github.com/perminder-klair/subwave/blob/main/docs/alexa-skill-template.md) covers the ASK CLI route.

Changing the station's name doesn't touch the skill. Alexa reads the current name each time, so "Starting Late Night Radio" follows whatever you call the station this week.
