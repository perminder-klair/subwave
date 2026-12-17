# YouLyPlus v5 source — directly vendored

Upstream: https://github.com/ibratabian17/YouLyPlus, source supplied by user (v5.0.0).
MIT License — copyright (c) 2025 Ibra Al Tabian; see LICENSE.

`lyricsRenderer.js` and `lyrics.css` are the complete upstream animation renderer and style engine, with narrowly documented integration shims (localization fallback, no-seek, no-wake-lock). `dynamicBkg.js` is retained separately because it integrates with site-specific artwork/audio hooks and must not silently replace Phosphoria's existing GPU compositor. It is not activated by this change.

Host bindings, document conversion, timing and lifecycle are in sibling SUB/WAVE adapter files. Never pass `audio.currentTime` of a live Icecast stream as song position.

Standalone-host integration notes (SUB/WAVE P14.1):

- Original YouLyPlus renderer's unqualified `currentSettings` symbols in two
  render helpers have been bound to the instance's settings; the extension
  previously supplied these as ambient state.
- The original options menu uses an ambient provider registry. The radio
  adapter supplies a no-provider registry because Navidrome owns retrieval.
- The reload item is omitted when the host offers no reload callback rather
  than exposing a dead action. Offset controls remain native and functional.
- Native offset persistence calls the host as `(songInfo, offsetMs)`. The
  adapter saves the second argument per track, not the songInfo object.
- The CSS still ships as a selector-scoped copy of upstream for the single
  Now Playing hero; the extension background compositor remains vendored but
  unmounted pending an explicit Phosphoria compositor integration.
- OpenSubsonic v2 extra cue agents and synchronized alternate language lines
  pass via the additive public lyrics document. Backing vocal cues and explicit
  guest voices map to native background/duet structures; translations and
  pronunciations align only when line start times match unambiguously.
