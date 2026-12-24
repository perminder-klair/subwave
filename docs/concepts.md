# Concepts

Seven things that get asked over and over — not because they're broken, but
because the name doesn't tell you what's underneath. Each section says what the
thing is, what changes when you move it, and where the control lives.

> Running a station already? The same material, illustrated, lives in the
> in-app manual at **/manual/concepts**. This page is the repo-side copy for
> someone reading on GitHub before they have a station to click around in.

- [Local Colour (and the other two dials)](#local-colour-and-the-other-two-dials)
- [Track Shortlist vs Agentic Tools](#track-shortlist-vs-agentic-tools)
- [Playlists vs shows](#playlists-vs-shows)
- [The stem cache](#the-stem-cache)
- [Private player vs stream password](#private-player-vs-stream-password)
- [Dayparts, and why they don't move with the sun](#dayparts-and-why-they-dont-move-with-the-sun)
- [Hearts: what a like actually does](#hearts-what-a-like-actually-does)

---

## Local Colour (and the other two dials)

**Where:** Admin → Personas → *(a persona)* → Behaviour.

Every persona carries three 0–10 dials: **Humour**, **Local Colour** and
**Warmth**. They are not sliders on a mixing desk — nothing scales
proportionally as you drag them. Each dial resolves to one of three bands:

| Value | Band |
| --- | --- |
| 0–3 | low |
| 4–6 | neutral |
| 7–10 | high |

Only a band **away from neutral** appends a sentence to the persona's prompt.
So 4, 5 and 6 are the same setting, and so are 7 and 10.

That is deliberate. A model cannot tell `humour=6` from `humour=7` in a raw
"7/10" instruction, so rather than pretend to a precision that isn't there, the
dial picks one of two style directives:

| Dial | Low band says | High band says |
| --- | --- | --- |
| **Humour** | Play it straight; keep any wit rare and understated. | Lean into dry, playful wit; an aside or a wink is welcome. |
| **Local Colour** | Keep it universal; skip local references and place-specific colour. | Lean on the local setting (the town, the hour) as texture. |
| **Warmth** | Keep a cool, dry distance; let the music carry the warmth. | Be warm and earnest; speak to the listener like a friend. |

**Local Colour specifically** governs how much the DJ reaches for *where and
when you are* — your town and the hour — as material. Turned up, a link
might open on the late hour or the town; turned down, the same DJ could be
broadcasting from anywhere. It leaves the weather out on purpose: links,
idents and handoffs are given no forecast, so a dial that asked for it got
invented weather. The weather skill is where the forecast goes on air.

Three things it does **not** do:

- It doesn't add facts. The place name and the clock come from the station
  context regardless, and the weather reaches only the segments given it (the
  weather skill, or any skill whose `context:` lists it); the dial only decides whether the DJ leans on them.
- It doesn't invent a second location. Exactly one place name reaches any
  prompt (the on-air location you set under Settings → Station). If the DJ names
  a different city, that's the model improvising, not the dial. Drop
  `{location}` from the DJ prompt template and the station hands that place to
  no prompt: the weather arrives without it, and every prompt tells the DJ not
  to say where you are, so a high dial leans on the hour instead.
- A persona left at the defaults renders a **byte-identical** prompt to a
  station that never had the dials, which is why upgrading changes nothing.

---

## Track Shortlist vs Agentic Tools

**Where:** Admin → Settings → Music selection → **How the DJ finds its next track**.

Both end at the same place — one track id, handed to the queue — and both run
inside a session and get logged. They apply the same show constraints, recency
and artist protections. They differ in *how the choice is reached*.

### Track Shortlist

The controller builds a varied set of eligible tracks, then asks the model once.

It combines suitable library signals, removes duplicates, applies the shared
policy and sends the survivors to the model as a list. The model makes **one
structured call**: pick one of these.

Configured passes rotate across the show's moods, energy bands, genres and
eras. Without a show mood, discovery uses the station's current mood. A soft
playlist anchor receives a pass; prepared episodes and sonic journeys retain
their priority. Server sonic neighbours are available when the music server
advertises support.

If the planned passes leave fewer than four candidates after balancing, the
controller can try up to two additional sources: starred tracks, then random
tracks. It skips a source already used this pick and stops when the list is
large enough. These top-ups retain the same filters and restrictions.

The completed list caps each artist at three tracks, except for strict
playlists and prepared artist episodes. Tracks recently offered but not chosen
receive a soft ranking penalty. The selection model also sees track duration,
the source that first found it, and factual time, weather and festival context.

- One LLM round-trip per track.
- Works on a small local model — there is no tool loop to get lost in.
- Bounded latency, bounded tokens.
- The model can only choose from what the pool already found.

### Agentic Tools (the default)

The model drives. It gets a toolbox of discovery tools —
similar songs, tracks like this one, search by sound, search by lyrics, by
mood, by energy, by genre, deep cuts, recently added, top songs by artist,
tracks toward a journey — and searches the library itself over the session's
chat history, then commits its pick with a `done` call.

- Several round-trips per track, so it can use more tokens and more wall-clock.
- Needs a model that is genuinely comfortable with multi-step tool calling.
- Bounded by the configured **Agent deadline**. A safe controller fallback
  keeps the broadcast moving if no choice arrives in time.

### Which to run

Start with **Track Shortlist** when you use modest local hardware, want a
predictable token budget, or your model does not reliably call tools. Try
**Agentic Tools** with a robust tool-capable model when you want it to explore
the library itself. Neither route is a claim of better musical taste or less
variety.

Two related behaviours worth knowing, whichever you pick:

- **Variety is enforced across the selection process.** A choice that repeats
  a recent artist or album may trigger a re-pick, so both routes observe the
  same protection before a track reaches air.
- **The daily token cap degrades in tiers.** Past the soft threshold the
  station reduces optional work; at the cap it stops calling the model and
  coasts on the fallback playlist. Music never stops.

---

## Playlists vs shows

They sound like alternatives. They're layers — a show can *use* playlists.

|  | Playlist | Show |
| --- | --- | --- |
| **What it is** | A named set of tracks | A block of programming on the schedule |
| **Lives in** | Your music server, or the station itself | `state/schedule.json`, edited in admin |
| **Has a time** | No | Yes — that's the point |
| **Has a persona / theme / topic** | No | Yes |
| **Where** | Admin → Playlists | Admin → Shows, Admin → Shows → Schedule |

A **playlist** is just tracks. You can build one by hand on your music server, or let
the playlist builder assemble one from a description ("late-night driving,
mostly instrumental, 90 minutes") — it merges candidates from the same vector,
mood and similarity machinery the picker uses, then makes one model call to
select and order them into an energy arc.

Saving one asks where to keep it:

- **On the music server**, your other music apps see it too. It only holds tracks
  from that server's own library, and it stays behind if you change server.
- **On the station**, it works with any music source, even a folder of files that
  has no playlists of its own. It can mix tracks from combined libraries, and it
  follows your music through a change of source. Other apps don't see it.

The music server is where a new one goes unless you pick, except when it can't
hold playlists or the station plays several libraries as one. A track that leaves
your library keeps its place in a station playlist, marked *Not in library*, and
plays again if it comes back.

A **show** is an hour (or several) with an identity: which persona is on air,
which theme the player wears, what the show is about, and a set of music
filters — moods, genres, eras, energies, vocals. The DJ still picks each track
live; the show narrows what it may pick from.

### Where they meet

A show can be **anchored** to one or more playlists. Then:

- **Anchored, not strict** — the playlist union becomes the show's dominant
  source, but the DJ may still reach outside it for a better fit.
- **Anchored + strict** — the playlist union is the show's entire universe.
  Every off-playlist candidate is dropped before ranking.

If a show pins playlists that resolve to nothing (deleted and recreated on
the music server, so the id moved), the anchor is **ignored and logged** — including a
note that the strict toggle had no effect. The show still airs; it just airs
unanchored. Re-select the playlists in the show editor to fix it.

A show can also **close listener requests** while it is on air (the show
editor's *Close listener requests*), for a live set or an album played start to
finish. Every player says so before anyone types, and a request sent anyway is
turned away with the same line. A listener request taken before the show
starts that would air inside it is dropped before it reaches the mixer, and
the booth log says so. What you queue yourself still plays.

### Rules of thumb

- Recurring identity, fixed hour, its own voice → **show**.
- A set of tracks you want to reach for, from anywhere → **playlist**.
- "This hour, only these tracks" → **show anchored to a playlist, strict on**.

---

## The stem cache

**Where:** Admin → Settings → Stems. Admin → Library → Stems plays a demo of what
stems are, lists anything stopping them on this station, and shows which recent
song changes used them.

Each stem style keeps its own cache setting, and the Stem cache switch shows and
changes only the one for the style in use. This section is about Legacy's cache,
which keeps whole-track stems. New Style separates stems as a pair is picked and
works with its cache off; with it on, it keeps each transition's stem windows
for reuse.

Stem-blend transitions mix the outgoing and incoming tracks by *instrument*
rather than crossfading two finished mixes: the outgoing drums duck out under
the incoming bass, vocals clear before the new vocal enters. Doing that needs
the four separated stems (drums, bass, other, vocals) for both sides of the
seam.

Separating stems takes far longer than the gap between two tracks, so it can't
happen at the seam. The analyzer separates them **during analysis** and writes
a head window (first 40s) and a tail window (last 20s) as FLAC under
`state/stems/<trackId>/`. A transition render is then a fast mix of cached
files.

### The trade-off

The cost is disk, and it is the only cost — the separation is paid for during
analysis whether you keep the output or not.

- Budget one is **~13–25 MB per track**. The ceiling is 25 MB; real caches run
  nearer 13 MB, because stem FLACs are mostly quiet channels and compress hard.
- The default budget is **15 GB**, so roughly 600–1,200 tracks.
- Past the budget, an LRU sweep evicts the least recently used directories.

The thing that surprises people: **a blend needs stems on *both* tracks of a
pair.** With half the library cached, far fewer than half your seams blend —
most fall back to a plain crossfade, which is not a failure, just the ordinary
behaviour. That is the honest reason to raise the budget: coverage of pairs,
not coverage of tracks. `subwave doctor` says this outright, with the track
count your current budget actually holds.

### Sizing it

- **Small library (a few thousand tracks)** — raise the budget until it covers
  the lot and let the analysis pass backfill.
- **Large library (tens of thousands)** — the budget will always bind. Blends
  will land on the tracks that happen to be cached.
- **Short on disk** — turn Legacy's cache off. Every Legacy seam becomes a
  crossfade and nothing else changes.
- **Moving it to a bigger disk** — bind-mount your disk at
  `<state>/stems`. There is no path setting; the mount is the mechanism.
  Mount it world-writable, or the analyzer (a different uid) can't write to it.

---

## Private player vs stream password

Two independent locks, one shared station password, both under
**Admin → Settings → Station → Privacy**. They're often confused because
turning either one on asks for the same password.

| | Private player | Stream password |
| --- | --- | --- |
| **Hides** | The web pages (`/`, `/listen`) and the app's player | The audio itself, on every mount |
| **Enforced by** | The web UI and the app | Icecast, via a callback to the controller |
| **Applies** | Live | Enabling/disabling needs a mixer restart; password changes are live |
| **Stops** `curl /stream.mp3` | **No** | Yes |

The short version: **the private player is a curtain, the stream password is a
lock.** The private player hides the interface; the now-playing endpoints stay
public (the player and admin dash need them) and anyone who knows
`/stream.mp3` can still listen. If you want actual gating, you want the stream
password — usually both together, so one prompt unlocks the page and the audio.

A third thing is often mistaken for these two: **HTTP Basic Auth in front of
the whole station**, applied at your own reverse proxy. That is not a SUB/WAVE
feature and it behaves differently — notably for the mobile apps.

Full detail on all three, including how to tune in from VLC, Sonos, hardware
radios and the apps once a password is on:
**[`docs/private-station.md`](private-station.md)**.

---

## Dayparts, and why they don't move with the sun

**Where:** Admin → Moods → Moments.

The station divides the day into eight named periods:

| Period | Hours (station timezone) |
| --- | --- |
| early-morning | 05:00–09:00 |
| morning | 09:00–12:00 |
| midday | 12:00–14:00 |
| afternoon | 14:00–17:00 |
| drive-time | 17:00–19:00 |
| evening | 19:00–22:00 |
| late-evening | 22:00–01:00 |
| after-hours | 01:00–05:00 |

These boundaries are **fixed wall-clock hours in the station's timezone**. They
are not derived from sunrise or sunset, and they are not configurable.

That reads oddly above roughly 55°N or below 55°S, where "evening" is full
daylight in June and pitch dark in December. It's a deliberate trade, for two
reasons. A daypart is a *programming* concept — "drive-time" means the end of
the working day, which is 17:00 whatever the sky is doing — and it has to be
predictable: the schedule, the mood plan and the show grid are all built
against named hours, and boundaries that drifted by three hours across the year
would quietly move your shows.

### What *is* sun-aware

The DJ's own description of the outside world. The station reads whether the
sun is up right now from Open-Meteo and puts that on the prompt, which is what
stops it describing dusk two hours after dark in December — or "the last of the
light" at 21:00 in June. That runs off real solar position at your coordinates,
so it is correct at any latitude. If the weather fetch fails, the flag is
simply absent and the model falls back to inferring from the clock.

### What you can change

Each period's **mood** is yours — Admin → Moods → Moments maps every daypart to
a mood from your vocabulary. So the lever at high latitude is not to move the
boundary but to retune what happens inside it: give a Nordic summer "evening" a
brighter mood than the default wind-down, and let the sun-aware flag keep the
DJ's language honest.

Two related nudges sit on top of the table and are not editable: the small
hours pull the speaking pace down regardless of which period the hour formally
belongs to, and commute windows push it up. A show with a pinned energy
overrides both — a scheduled slot is an explicit operator decision.

---

## Hearts: what a like actually does

There are two hearts, and they are not the same signal.

- **The listener heart**, on the player. One like per apparent listener per
  *airing* — the same song aired again later is likeable again. Listeners have
  no accounts, so "apparent listener" is an HMAC of the IP; the raw address is
  never stored, and everyone behind one NAT shares a key. It's lightweight
  dedup, not identity.
- **The operator heart**, in Admin → Library. Curation, not a taste snapshot.

### What a like does by default

By default, **nothing to rotation.** A like is recorded, it shows up in stats,
and — if Navidrome starring is on — the track is starred in Navidrome. The DJ
does not know about it.

Rotation influence is opt-in: **Admin → Settings → Listeners → AI DJ influence → Use likes to influence picks**.
Turned on, the most-liked tracks become one more source feeding the candidate
pool, capped like every other source. It is a weighted preference, never a
lock — the crowd can steer the pool without taking it over. By default that's
the top 10 tracks liked in the last 30 days (both numbers are settings; a
window of 0 means all time).

### Why the two hearts age differently

An operator heart is **exempt from the window and from the record trim**. A
listener like ageing out of the 30-day window is a taste snapshot expiring,
which is correct. An operator like ageing out would be the DJ forgetting
curation you set by hand, which is not.

### Clearing them

Yes. Per track, in **Admin → Library**:

- **Un-heart** (the row's heart) as the operator — removes only your heart. If
  it was the last like standing and Navidrome starring is on, the track is
  unstarred there too.
- **Clear all likes** — drops the listener likes on that track as well. It sits
  in the track editor (the row's pencil, "Edit infos manually"; "Edit infos" in
  the phone row menu) beside **Clear tags**, shown while the track has likes,
  and in the phone row menu.

Note the asymmetry: un-hearting as the operator leaves listener likes in place;
**Clear all likes** removes both, and is how a track that only listeners liked
leaves the Liked list, even after it has left the library.

To wipe the whole store there is no button — it's `DELETE /likes` on the admin
API:

```bash
curl -u "$ADMIN_USER:$ADMIN_PASS" -X DELETE https://radio.example.com/api/likes
```
