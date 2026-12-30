# Changelog

## Unreleased

### Bug fixes

* **upgrade:** Preserve existing multi-station Navidrome connections with a
  one-time startup migration before environment credentials become inactive
  ([#1785](https://github.com/perminder-klair/subwave/issues/1785)). The migration
  covers inactive profiles, preserves per-field environment overrides, and
  resumes after interrupted writes. New and duplicated profiles remain
  independent. Operators who already reconfigured profiles under #1777 must
  mark those profiles before upgrading. See [upgrade and recovery steps](docs/multi-station.md#upgrading-existing-profiles).

## [1.41.0](https://github.com/perminder-klair/subwave/compare/v1.40.0...v1.41.0) (2026-12-29)


### Features

* **webhooks:** say which station sent a payload ([#2810](https://github.com/perminder-klair/subwave/issues/2810)) ([24545d2](https://github.com/perminder-klair/subwave/commit/24545d2cd9e77a3ad5f3f7caec69d52c33ad0d9f))


### Bug Fixes

* **admin:** refresh Mixing Desk beat markers after grid preparation ([#2885](https://github.com/perminder-klair/subwave/issues/2885)) ([382cdc0](https://github.com/perminder-klair/subwave/commit/382cdc0f340b73d02f031119b446d595c2fa25b9))
* **analyzer:** map beats in a file with a tag after its last frame, and say why one fails ([#2567](https://github.com/perminder-klair/subwave/issues/2567)) ([#2891](https://github.com/perminder-klair/subwave/issues/2891)) ([17f5731](https://github.com/perminder-klair/subwave/commit/17f5731f0433d572a884f5b10e8db9697d7e82f5))
* **dj:** send artist names in every non-Latin script to the writer on announce links ([#2893](https://github.com/perminder-klair/subwave/issues/2893)) ([5b32873](https://github.com/perminder-klair/subwave/commit/5b328730e623e0b4b3732c29eb84b737ece005cf))
* **picker:** look past the nearest sound-alikes for a way out of a genre run ([#2892](https://github.com/perminder-klair/subwave/issues/2892)) ([1633f90](https://github.com/perminder-klair/subwave/commit/1633f90d2bf73640a5f9549c7ded59f641546623))
* **skills:** a now-playing dig on DuckDuckGo asks for the song by name ([#2757](https://github.com/perminder-klair/subwave/issues/2757)) ([#2896](https://github.com/perminder-klair/subwave/issues/2896)) ([8d00b6c](https://github.com/perminder-klair/subwave/commit/8d00b6c8d1d5996613b97b5eaba50412de46809e))
* **skills:** a skill with nothing fetched airs nothing ([#2757](https://github.com/perminder-klair/subwave/issues/2757)) ([#2890](https://github.com/perminder-klair/subwave/issues/2890)) ([aa882e1](https://github.com/perminder-klair/subwave/commit/aa882e1d983c0049796ec218cbb696cd20853215))
* **tts:** replace ElevenLabs preset voices that are expiring or renamed ([#2888](https://github.com/perminder-klair/subwave/issues/2888)) ([f2189b3](https://github.com/perminder-klair/subwave/commit/f2189b35c379eabb14a6ade84ba905c24f07f6b9))


### Performance

* **web:** draw the stem dial flat, so it keeps up on low-end phones ([#2887](https://github.com/perminder-klair/subwave/issues/2887)) ([a8738a1](https://github.com/perminder-klair/subwave/commit/a8738a11f547f4eaf971ffd4669056cc95422902))


### Documentation

* **tts:** run Chatterbox on an Apple Silicon Mac's GPU ([#2813](https://github.com/perminder-klair/subwave/issues/2813)) ([952980f](https://github.com/perminder-klair/subwave/commit/952980fee6c50a9b3f32d21b800ca262dab4ac98)), closes [#2409](https://github.com/perminder-klair/subwave/issues/2409)


### Build

* **broadcast:** apply Debian updates to the runtime image ([#2687](https://github.com/perminder-klair/subwave/issues/2687)) ([192af42](https://github.com/perminder-klair/subwave/commit/192af421e28357e3f3086c51d0ce78692e18dba1))

## [1.40.0](https://github.com/perminder-klair/subwave/compare/v1.39.0...v1.40.0) (2026-12-27)


### Features

* **admin:** drag the Mixing Desk playhead to sync the timeline ([#2753](https://github.com/perminder-klair/subwave/issues/2753)) ([5c09b36](https://github.com/perminder-klair/subwave/commit/5c09b3673d5092eb7998c28d1935d122226f0d28))
* **admin:** pages slide in the direction you went ([#2774](https://github.com/perminder-klair/subwave/issues/2774)) ([041ac37](https://github.com/perminder-klair/subwave/commit/041ac37a009f151357b7ad67c40d40b271d65e58))
* **admin:** redesign sign-in, warn before a lockout, and keep the page you opened ([#2789](https://github.com/perminder-klair/subwave/issues/2789)) ([92dd296](https://github.com/perminder-klair/subwave/commit/92dd2967f83b493d24a1bbc9f8552559dab147f7))
* **admin:** show a blend inside the Mixing Desk's waveform, without moving the page ([#2809](https://github.com/perminder-klair/subwave/issues/2809)) ([6921e24](https://github.com/perminder-klair/subwave/commit/6921e24bdbbdc452ee61ac873dd681d29cd3d6b6))
* **admin:** undo, redo and copy a day on the schedule ([#2825](https://github.com/perminder-klair/subwave/issues/2825)) ([9b14031](https://github.com/perminder-klair/subwave/commit/9b14031eb23646973e0a57b4d2f058ca2767d831))
* **analyzer:** Improve Librosa BPM accuracy for all stations and add Library BPM Analysis ([#2643](https://github.com/perminder-klair/subwave/issues/2643)) ([7b14d13](https://github.com/perminder-klair/subwave/commit/7b14d13748dcb7bed9bc33cd8402ff02b6ac2fd2))
* **axo:** play lyrics on AXO-1's lid, halve its repainting, and rest the speakers in silence ([#2831](https://github.com/perminder-klair/subwave/issues/2831)) ([e47bf9b](https://github.com/perminder-klair/subwave/commit/e47bf9b25ed1e2bb76f8294ae1e87b68439d0c53))
* **bpm:** accept a Hybrid BPM suggestion, and undo it by itself ([#2874](https://github.com/perminder-klair/subwave/issues/2874)) ([1cca594](https://github.com/perminder-klair/subwave/commit/1cca594e628e751acd51901d079a4da86f24bcf5))
* **bpm:** check Basic BPM readings against the beat grid ([#2867](https://github.com/perminder-klair/subwave/issues/2867)) ([c68abb8](https://github.com/perminder-klair/subwave/commit/c68abb8f2ab07c3582679703f2ffc8db90aab579))
* **dash:** a Stop speech button ends what the DJ is saying ([#2761](https://github.com/perminder-klair/subwave/issues/2761)) ([d7bc068](https://github.com/perminder-klair/subwave/commit/d7bc068913e39530251c8a57aa50071b69d2cd1c)), closes [#2759](https://github.com/perminder-klair/subwave/issues/2759)
* **personas:** DJ mode gets its own section, and you can hear it ([#2778](https://github.com/perminder-klair/subwave/issues/2778)) ([236e12e](https://github.com/perminder-klair/subwave/commit/236e12e1e70daceb56276dc81d35e0af22e0a41b))
* **picker:** the DJ leans towards close tempos while Stem Blend is on ([#2781](https://github.com/perminder-klair/subwave/issues/2781)) ([77c1b37](https://github.com/perminder-klair/subwave/commit/77c1b379e4bca39cdad0683896fc822a90bb6b8a))
* **playlists:** the station keeps its own playlists, on any music source ([#2762](https://github.com/perminder-klair/subwave/issues/2762)) ([f6dad86](https://github.com/perminder-klair/subwave/commit/f6dad8691c39986407c5d88208da7868cc44d20b))
* **stems:** a station can try Stem Beats before Stem Blend ([#2842](https://github.com/perminder-klair/subwave/issues/2842)) ([3b95aa1](https://github.com/perminder-klair/subwave/commit/3b95aa1bd34330858d502d887c41191ded39debf))
* **stems:** a tempo-matched blend reads bars through misplaced bar marks ([#2773](https://github.com/perminder-klair/subwave/issues/2773)) ([6072b60](https://github.com/perminder-klair/subwave/commit/6072b608ed1e4a0ef0b8ef886071b41e18beb632)), closes [#2661](https://github.com/perminder-klair/subwave/issues/2661)
* **stems:** a tempo-matched blend steps past an unsteady intro or outro ([#2770](https://github.com/perminder-klair/subwave/issues/2770)) ([03f3ba9](https://github.com/perminder-klair/subwave/commit/03f3ba97e1d633f7be4c1e47d69b4aa80185acc8)), closes [#2661](https://github.com/perminder-klair/subwave/issues/2661)
* **stems:** bring Stem Beats back as the backup for a Stem Blend ([#2805](https://github.com/perminder-klair/subwave/issues/2805)) ([b046ae4](https://github.com/perminder-klair/subwave/commit/b046ae4e2748db0dcfc4356a9e58ed8c7c142943))
* **stems:** hand a Stem Blend over between two lines, not across them ([#2840](https://github.com/perminder-klair/subwave/issues/2840)) ([73168fc](https://github.com/perminder-klair/subwave/commit/73168fcf53758c9cda2c467e29fe237107077141))
* **stems:** hand over between singers at half and double tempo ([#2860](https://github.com/perminder-klair/subwave/issues/2860)) ([8378bd8](https://github.com/perminder-klair/subwave/commit/8378bd8c9d48a9ff65274fcab94313cc6e9c6cac))
* **stems:** one Stem mixes switch in place of the Legacy and New Style options ([#2793](https://github.com/perminder-klair/subwave/issues/2793)) ([77edf01](https://github.com/perminder-klair/subwave/commit/77edf01321f7a372cb5065c44c0fbe623b605264)), closes [#2661](https://github.com/perminder-klair/subwave/issues/2661)
* **stems:** optional tempo match for the New Style Stem Blend ([#2765](https://github.com/perminder-klair/subwave/issues/2765)) ([a998b6d](https://github.com/perminder-klair/subwave/commit/a998b6dac6c6ddced68a53a7f65f108e990e8be7))
* **stems:** swap the bass on one bar line in a Stem Blend ([#2800](https://github.com/perminder-klair/subwave/issues/2800)) ([17db3aa](https://github.com/perminder-klair/subwave/commit/17db3aa7885027cbe74361230ba889c070563878))
* **stems:** tempo-matched blends swap the singers and hold their volume ([#2776](https://github.com/perminder-klair/subwave/issues/2776)) ([74df16e](https://github.com/perminder-klair/subwave/commit/74df16e83d09ddf6bd2d22f9943b243f48a8863c)), closes [#2661](https://github.com/perminder-klair/subwave/issues/2661)
* **stems:** wider tempo-matched blends, and a fallback that says why ([#2772](https://github.com/perminder-klair/subwave/issues/2772)) ([39f87d1](https://github.com/perminder-klair/subwave/commit/39f87d1739851a566eca58b3df09938cd8bff261)), closes [#2661](https://github.com/perminder-klair/subwave/issues/2661)
* **themes:** optional admin field and outline colours ([#2760](https://github.com/perminder-klair/subwave/issues/2760)) ([087b121](https://github.com/perminder-klair/subwave/commit/087b121ee9669fbda56a2bd7a67e6945bdae6743))
* **web:** a record shows a stem change ring by ring, on the Mixing Desk, the Stems page and the landing page ([#2783](https://github.com/perminder-klair/subwave/issues/2783)) ([367d8b3](https://github.com/perminder-klair/subwave/commit/367d8b30ae79cc45a0ebe04a132cc7ca4241efed))
* **web:** a shorter Studio page that closes on the app itself ([#2846](https://github.com/perminder-klair/subwave/issues/2846)) ([f90c032](https://github.com/perminder-klair/subwave/commit/f90c032fa802b8b37378bc214620880104ad8868))
* **web:** AXO-1 shows the cover and lyrics, follows the kick, and costs less to run ([#2832](https://github.com/perminder-klair/subwave/issues/2832)) ([7d37aa8](https://github.com/perminder-klair/subwave/commit/7d37aa89300dc241e74fcc85572efc7e2873ce77))
* **web:** calmer Classic header and stage, and no more clipped titles ([#2850](https://github.com/perminder-klair/subwave/issues/2850)) ([d507db7](https://github.com/perminder-klair/subwave/commit/d507db7954db17e3cf84742e35c2945640f68584))
* **web:** focus mode for the Classic skin, the song on air as a record ([#2827](https://github.com/perminder-klair/subwave/issues/2827)) ([9523d8f](https://github.com/perminder-klair/subwave/commit/9523d8f541f7618e7df897b140c3424b61d77d28))
* **web:** Google Analytics without cookies, and Studio page click events ([#2849](https://github.com/perminder-klair/subwave/issues/2849)) ([49f140a](https://github.com/perminder-klair/subwave/commit/49f140acffdfaedd68f87308e9ce05f02154b868))
* **web:** plainer landing page, and analytics events for its main actions ([#2844](https://github.com/perminder-klair/subwave/issues/2844)) ([0e9e646](https://github.com/perminder-klair/subwave/commit/0e9e6460f4453b11855a1ebc202cceba7fb35c4e))
* **web:** press kit page at /press, and fresh screenshots across the site ([#2838](https://github.com/perminder-klair/subwave/issues/2838)) ([cc7de8b](https://github.com/perminder-klair/subwave/commit/cc7de8b2eddd57c661a602024eff0a6c32586e03))
* **web:** rebuild the Cloud page around what each plan takes off your hands ([#2848](https://github.com/perminder-klair/subwave/issues/2848)) ([f1305dc](https://github.com/perminder-klair/subwave/commit/f1305dc00948bc77c335d2d6f8115f43286db5db))
* **web:** rebuild the stations page as a world receiver ([#2856](https://github.com/perminder-klair/subwave/issues/2856)) ([06892fa](https://github.com/perminder-klair/subwave/commit/06892fa1c6ab1ab421b8f5ccaeceec682b7bd10c))
* **web:** redo the Platter skin as one record cut from the song ([#2833](https://github.com/perminder-klair/subwave/issues/2833)) ([b75739d](https://github.com/perminder-klair/subwave/commit/b75739dbc8a75e1d81089dec426697c7708e5bce))
* **web:** show the phone app on the Studio page, and give the Desk its full width ([#2855](https://github.com/perminder-klair/subwave/issues/2855)) ([06c5787](https://github.com/perminder-klair/subwave/commit/06c57876e152b7bed0f052c56c1e77609407531c))
* **web:** Unit SW-9's fader picks levels, wave or lyrics, and the DJ takes over the window ([#2826](https://github.com/perminder-klair/subwave/issues/2826)) ([0d7153e](https://github.com/perminder-klair/subwave/commit/0d7153ec3f64a14b46b48db891971fed477ac11e))


### Bug Fixes

* **admin:** line Broadcast and Listeners up with Steer and Takeover ([#2748](https://github.com/perminder-klair/subwave/issues/2748)) ([029ad2e](https://github.com/perminder-klair/subwave/commit/029ad2e09cf60d4740c4927fb85fe730e33389e2))
* **admin:** list a blend's stages in order on the Mixing Desk, and poll it once ([#2808](https://github.com/perminder-klair/subwave/issues/2808)) ([baa470b](https://github.com/perminder-klair/subwave/commit/baa470b642f255da5c4c910281f021c3c5928929))
* **admin:** make the schedule readable, and fit the whole week on the page ([#2823](https://github.com/perminder-klair/subwave/issues/2823)) ([2e9e138](https://github.com/perminder-klair/subwave/commit/2e9e138e9e588d8bda805a02fcddf8b160166b63))
* **admin:** move the Mixing Desk's glass handle off the waveform ([#2768](https://github.com/perminder-klair/subwave/issues/2768)) ([b60d1df](https://github.com/perminder-klair/subwave/commit/b60d1df177f69f9e67c812f24e3b3a8dff8f097c))
* **admin:** open a blend's parts by themselves every time, and caption the record again ([#2822](https://github.com/perminder-klair/subwave/issues/2822)) ([64ddfdf](https://github.com/perminder-klair/subwave/commit/64ddfdf6f40cbdf081479e85c33fdd90169a2e06))
* **analyzer:** read an MP4 with a trailing index to its end ([#2782](https://github.com/perminder-klair/subwave/issues/2782)) ([#2791](https://github.com/perminder-klair/subwave/issues/2791)) ([00e8ab9](https://github.com/perminder-klair/subwave/commit/00e8ab9a090dfe1437d8b5c228b2a1763c1aa491))
* **bpm:** save Hybrid increases short of a double ([#2875](https://github.com/perminder-klair/subwave/issues/2875)) ([4b8e2a9](https://github.com/perminder-klair/subwave/commit/4b8e2a9c2fbb8716c02a1489f36f92c502d3012c))
* **config:** use the default when a numeric env var is mistyped ([#2812](https://github.com/perminder-klair/subwave/issues/2812)) ([6023025](https://github.com/perminder-klair/subwave/commit/602302540b54e25db4f3311ba3182a8b5df91853))
* **dash:** show Stop speech only while the DJ is talking, and fill the Broadcast card ([#2820](https://github.com/perminder-klair/subwave/issues/2820)) ([c6eac28](https://github.com/perminder-klair/subwave/commit/c6eac28dd0d5383deff34b960de4598df7c4dda6))
* **deps:** clear npm audit and refresh in-range packages in web and controller ([#2797](https://github.com/perminder-klair/subwave/issues/2797)) ([7db6cb8](https://github.com/perminder-klair/subwave/commit/7db6cb8deaef9312b07970a0d1f059b8688044a7))
* **dj:** drop "half six" and "just after 10" from prompt memory ([#2859](https://github.com/perminder-klair/subwave/issues/2859)) ([cb523f9](https://github.com/perminder-klair/subwave/commit/cb523f95df1b3640544a1398b555c58e36795424))
* **dj:** keep the clock time out of idents and prompt memory ([#2777](https://github.com/perminder-klair/subwave/issues/2777)) ([03d46e6](https://github.com/perminder-klair/subwave/commit/03d46e66828039e44521b7437687aabd0a766986)), closes [#2763](https://github.com/perminder-klair/subwave/issues/2763)
* **dj:** repeat the no-request rule after a show's brief, and say when a request has no name ([#2780](https://github.com/perminder-klair/subwave/issues/2780)) ([c13ca95](https://github.com/perminder-klair/subwave/commit/c13ca952ba8acc3b59e95ed578143584f2329b18)), closes [#2644](https://github.com/perminder-klair/subwave/issues/2644)
* **library:** fold the tidying tools into one Tidy up tab ([#2877](https://github.com/perminder-klair/subwave/issues/2877)) ([6000758](https://github.com/perminder-klair/subwave/commit/600075877fdf81bb5de5e3d3c88b2d683b9503cb))
* **library:** only the controller creates library.db, and it notices when its open file is gone ([#2785](https://github.com/perminder-klair/subwave/issues/2785)) ([f72114a](https://github.com/perminder-klair/subwave/commit/f72114aad36f7044acb2a09a30d406be2c3a2409))
* **likes:** take a like for the song still being heard, once per airing ([#2843](https://github.com/perminder-klair/subwave/issues/2843)) ([0bf81e9](https://github.com/perminder-klair/subwave/commit/0bf81e9a792c754569860006b006712b20cb3ea7))
* **llm:** a done the recovery run wrote as text answers at once ([#2775](https://github.com/perminder-klair/subwave/issues/2775)) ([23a9f72](https://github.com/perminder-klair/subwave/commit/23a9f722ed974ef6da713b607159c7accfca38ab))
* **llm:** an agentic pick answers on its last native step instead of searching there ([#2806](https://github.com/perminder-klair/subwave/issues/2806)) ([4ae06d9](https://github.com/perminder-klair/subwave/commit/4ae06d9f4689fda8f9fc64d39b126f4e607b99a4)), closes [#2795](https://github.com/perminder-klair/subwave/issues/2795)
* **llm:** correct selection prompts that disagreed with the code ([#2858](https://github.com/perminder-klair/subwave/issues/2858)) ([7e76449](https://github.com/perminder-klair/subwave/commit/7e7644944bc7923dc76826906dac16e76cb0efe0))
* **llm:** keep a detected Ollama through an outage, and read its leaked done call ([#2575](https://github.com/perminder-klair/subwave/issues/2575)) ([#2754](https://github.com/perminder-klair/subwave/issues/2754)) ([12bc48f](https://github.com/perminder-klair/subwave/commit/12bc48f3e8d5b004e1312bbdc4de575f80d27d3c))
* **mixer:** a skip no longer cuts off speech on air ([#2750](https://github.com/perminder-klair/subwave/issues/2750)) ([#2752](https://github.com/perminder-klair/subwave/issues/2752)) ([38cc6bc](https://github.com/perminder-klair/subwave/commit/38cc6bc0296ecd935cfa65dba86eccd124a3ee21))
* **onboarding:** a re-run of the wizard changes only what you changed ([#2790](https://github.com/perminder-klair/subwave/issues/2790)) ([869e2d1](https://github.com/perminder-klair/subwave/commit/869e2d164a93c22c1ff9d922366c8a3507dd147a))
* **onboarding:** hold the wizard on a library with no music in it ([#2807](https://github.com/perminder-klair/subwave/issues/2807)) ([d5ee5f0](https://github.com/perminder-klair/subwave/commit/d5ee5f036ff21b5e18e52341742016668f61942b))
* **onboarding:** keep answers on reload, and four smaller wizard fixes ([#2804](https://github.com/perminder-klair/subwave/issues/2804)) ([320032a](https://github.com/perminder-klair/subwave/commit/320032abf25e151188cf4d16bc74ffacbbfcba97))
* **onboarding:** keep the station name, place and DJ entered in the wizard ([#2788](https://github.com/perminder-klair/subwave/issues/2788)) ([982cf44](https://github.com/perminder-klair/subwave/commit/982cf44d963c59b014cbd983222998b51cccc9d9)), closes [#2787](https://github.com/perminder-klair/subwave/issues/2787)
* **onboarding:** test the music connection before going on ([#2803](https://github.com/perminder-klair/subwave/issues/2803)) ([4f4b022](https://github.com/perminder-klair/subwave/commit/4f4b0220303a08fc98f89c3ee01fe4f440d7b7d4))
* **player:** time a track through its stem clips ([#2841](https://github.com/perminder-klair/subwave/issues/2841)) ([da77692](https://github.com/perminder-klair/subwave/commit/da776929212c4e7e1f7b2de904bda7295091544f))
* **playlists:** only the controller creates playlists.db, and it notices when its open file is gone ([#2798](https://github.com/perminder-klair/subwave/issues/2798)) ([b980baf](https://github.com/perminder-klair/subwave/commit/b980baf25c75569ac9f80a9e524cff10330e3542)), closes [#2794](https://github.com/perminder-klair/subwave/issues/2794)
* **queue:** a skip never lands on the waiting stem blend ([#2879](https://github.com/perminder-klair/subwave/issues/2879)) ([46c2234](https://github.com/perminder-klair/subwave/commit/46c22347510fdab6b8a4b4d7c972293d204664c0))
* **request:** match one act of a joint credit in the direct lane too ([#2819](https://github.com/perminder-klair/subwave/issues/2819)) ([76be093](https://github.com/perminder-klair/subwave/commit/76be093a8081effa5c67ff407d6d9dfffac25442))
* **requests:** refuse a repeat by song, not only by track id ([#2828](https://github.com/perminder-klair/subwave/issues/2828)) ([2f46736](https://github.com/perminder-klair/subwave/commit/2f467365b05fc00731bf253c1aaee03cf196c2c4))
* **request:** stop telling listeners a song the library holds is missing ([#2818](https://github.com/perminder-klair/subwave/issues/2818)) ([d3a2550](https://github.com/perminder-klair/subwave/commit/d3a2550e2d0900efa2fc2ac3ff94c01d6c6ec3fb))
* **settings:** accept model ids up to 256 characters ([#2738](https://github.com/perminder-klair/subwave/issues/2738)) ([#2751](https://github.com/perminder-klair/subwave/issues/2751)) ([6ed1706](https://github.com/perminder-klair/subwave/commit/6ed17063eecd8e6f0824f89958ffcc8a6461b3ae))
* **skills:** keep a worktree's station data outside the worktree, and tear its stack down first ([#2786](https://github.com/perminder-klair/subwave/issues/2786)) ([e7fa932](https://github.com/perminder-klair/subwave/commit/e7fa932c10d688b7794abd71443e03dfd9fba2cc))
* **skills:** only the admin password can trust a skill's code ([#2862](https://github.com/perminder-klair/subwave/issues/2862)) ([8d33e65](https://github.com/perminder-klair/subwave/commit/8d33e654b6eefdd9e12e94f522204439c54c1571))
* **skills:** word a segment for where it lands on the track on air ([#2756](https://github.com/perminder-klair/subwave/issues/2756)) ([#2779](https://github.com/perminder-klair/subwave/issues/2779)) ([b480a75](https://github.com/perminder-klair/subwave/commit/b480a75abf7cc403b388a4afde10af414a8a6e6f))
* **stems:** count a mix clip on the way when timing the next pick ([#2839](https://github.com/perminder-klair/subwave/issues/2839)) ([e178533](https://github.com/perminder-klair/subwave/commit/e17853378e60f4e7ee0910b8e7fdd0168efbbc16))
* **stems:** hand over early when the outgoing music stops, and stretch both songs at once ([#2817](https://github.com/perminder-klair/subwave/issues/2817)) ([c3bc089](https://github.com/perminder-klair/subwave/commit/c3bc089a3fe07bb985f75c63f37ce438bd25a55f))
* **stems:** keep beds and live mic breaks out of the middle of a stem blend ([#2799](https://github.com/perminder-klair/subwave/issues/2799)) ([#2802](https://github.com/perminder-klair/subwave/issues/2802)) ([f8e6486](https://github.com/perminder-klair/subwave/commit/f8e6486ebbc4c8c69215b7aa30491cf0cdcb7b32))
* **stems:** keep Stem Blend eligible after an accepted size-changing retag ([#2863](https://github.com/perminder-klair/subwave/issues/2863)) ([0394a78](https://github.com/perminder-klair/subwave/commit/0394a78a743149238b1d0ac4d205b1f67a2c2248))
* **stems:** line up the kicks in a tempo-matched Stem Blend ([#2769](https://github.com/perminder-klair/subwave/issues/2769)) ([f47e3a2](https://github.com/perminder-klair/subwave/commit/f47e3a26e79a874b321cee819599ed13672c87be))
* **stems:** match tempos on the beat grid, and look further for a steady beat ([#2784](https://github.com/perminder-klair/subwave/issues/2784)) ([30f32de](https://github.com/perminder-klair/subwave/commit/30f32dea3e334d3e240e4073fd4737556ffdb0aa))
* **stems:** pick a held track's successor before a short track ahead of it starts ([#2829](https://github.com/perminder-klair/subwave/issues/2829)) ([9ba3eec](https://github.com/perminder-klair/subwave/commit/9ba3eec8037b31cae90155163ac04de540def001))
* **stems:** repair historical tail provenance without changing BPM ([#2864](https://github.com/perminder-klair/subwave/issues/2864)) ([e2a0a71](https://github.com/perminder-klair/subwave/commit/e2a0a719d55111155d1621e6d8b866a3ace1b2ce))
* **stems:** repair mismatched Blend tails during pair preparation ([#2865](https://github.com/perminder-klair/subwave/issues/2865)) ([52af315](https://github.com/perminder-klair/subwave/commit/52af3155995d44971b91934dd96adbab34308501))
* **stems:** say why a blend is plain, and stop retrying behind a stem mix ([#2852](https://github.com/perminder-klair/subwave/issues/2852)) ([a34540c](https://github.com/perminder-klair/subwave/commit/a34540c880b92973bfa2763bf75817e4927f2422))
* **stems:** the clip verifier no longer times silence as kicks ([#2771](https://github.com/perminder-klair/subwave/issues/2771)) ([b7f0860](https://github.com/perminder-klair/subwave/commit/b7f086037aab9d9545f6bfe02907e76bbb21a66b))
* **stems:** wait for a short analyzer job instead of dropping the Stem Blend ([#2868](https://github.com/perminder-klair/subwave/issues/2868)) ([9c8968b](https://github.com/perminder-klair/subwave/commit/9c8968bf4eb90d557cc396864007e17296e81e2f))
* **tts:** speak through a Fish Audio model that takes no custom speed ([#2834](https://github.com/perminder-klair/subwave/issues/2834)) ([6de6df9](https://github.com/perminder-klair/subwave/commit/6de6df9b9f954765de6f4298b19c082e4a3c0826)), closes [#2814](https://github.com/perminder-klair/subwave/issues/2814)
* **web:** a slim Listen button in the header, and a landing hero on one grid ([#2853](https://github.com/perminder-klair/subwave/issues/2853)) ([015f2f3](https://github.com/perminder-klair/subwave/commit/015f2f35849eb1bf0845170b1a72a750e0de8d16))
* **web:** cut the admin clock down to the dial and the time ([#2878](https://github.com/perminder-klair/subwave/issues/2878)) ([7309843](https://github.com/perminder-klair/subwave/commit/730984307181b3bb99e7d0a146f04affe541f90d))
* **web:** keep the footer's own-site links in the browser ([#2851](https://github.com/perminder-klair/subwave/issues/2851)) ([c8877c7](https://github.com/perminder-klair/subwave/commit/c8877c74ba2de69d57feebf19cf503089cecce81))
* **web:** keep the site header on one row at tablet widths ([#2854](https://github.com/perminder-klair/subwave/issues/2854)) ([f24f973](https://github.com/perminder-klair/subwave/commit/f24f973e6bc31c846a2ff4a9304c53f1c102ca0e))
* **web:** smooth landing scroll, a header that stays, and sleeves for the sample map ([#2758](https://github.com/perminder-klair/subwave/issues/2758)) ([f52dd60](https://github.com/perminder-klair/subwave/commit/f52dd60448af4f6e9eb60a897af3d338b3041e91))
* **web:** stop cutting the landing skyline's rings, and give it real parallax ([#2847](https://github.com/perminder-klair/subwave/issues/2847)) ([defd17a](https://github.com/perminder-klair/subwave/commit/defd17a77fedce7be027825b0b25a82633b7485d))
* **web:** the admin fits a phone ([#2766](https://github.com/perminder-klair/subwave/issues/2766)) ([15432a6](https://github.com/perminder-klair/subwave/commit/15432a6f6e51dc91f097dcf023c158d072be6532))


### Performance

* **debug:** send the Debug page only what changed ([#2873](https://github.com/perminder-klair/subwave/issues/2873)) ([003b11f](https://github.com/perminder-klair/subwave/commit/003b11f6cc79c4ea029d38a65a14a2a7e2c02810))
* **observatory:** stop rebuilding the map every time a track airs ([#2871](https://github.com/perminder-klair/subwave/issues/2871)) ([8b6b84a](https://github.com/perminder-klair/subwave/commit/8b6b84a719f38b73cbccc5798ec9d453013d387d))
* **player:** let the tune-in ring rest ([#2872](https://github.com/perminder-klair/subwave/issues/2872)) ([049020b](https://github.com/perminder-klair/subwave/commit/049020b25ab03bb4d0f573c26a6b274bdc1b47ae))
* **web:** let the admin clock, AXO and TTY rest ([#2876](https://github.com/perminder-klair/subwave/issues/2876)) ([ff16ea1](https://github.com/perminder-klair/subwave/commit/ff16ea1603ad405e3bf75b69843b8511e34e1da2))
* **web:** let the admin rest when nothing is happening ([#2869](https://github.com/perminder-klair/subwave/issues/2869)) ([4a31737](https://github.com/perminder-klair/subwave/commit/4a31737c9ab8964bff4995f774ba9ae4f2bcda5b))
* **web:** stop sending every theme's fonts to every page ([#2870](https://github.com/perminder-klair/subwave/issues/2870)) ([d42b8ae](https://github.com/perminder-klair/subwave/commit/d42b8aeca48ee6d5a72687fa24dfd2ed580e486a))
* **web:** stop the landing page and player drawing at rest ([#2861](https://github.com/perminder-klair/subwave/issues/2861)) ([2769e28](https://github.com/perminder-klair/subwave/commit/2769e28125331f04427aa6697415cadbc39c373c))


### Documentation

* **library-db:** correct a comment that said foreign_keys is off ([#2830](https://github.com/perminder-klair/subwave/issues/2830)) ([5790f89](https://github.com/perminder-klair/subwave/commit/5790f89f4f1fb3c535d5c5fd40a5267a274294e5))
* **news:** let the singer finish, the 1.40 dispatch with its film ([#2881](https://github.com/perminder-klair/subwave/issues/2881)) ([ed9c79a](https://github.com/perminder-klair/subwave/commit/ed9c79af3bad77ff913be8d7ef995951e289fa84))
* **news:** put your ear to the glass, a dispatch on the Glass skin with its film ([#2746](https://github.com/perminder-klair/subwave/issues/2746)) ([845dd6f](https://github.com/perminder-klair/subwave/commit/845dd6f0e73b9afe69619880baf28b0fe87931d8))
* **news:** take the desk, a dispatch on the Studio with its film ([#2745](https://github.com/perminder-klair/subwave/issues/2745)) ([ecb7b9e](https://github.com/perminder-klair/subwave/commit/ecb7b9ec33e50e51abf4f9c2765149bc2002d1cf))
* **setup:** give the desktop app an equal place in the setup guide ([#2845](https://github.com/perminder-klair/subwave/issues/2845)) ([210c085](https://github.com/perminder-klair/subwave/commit/210c0850f4073240a06ae388726d4fa761e252c6))
* **web:** the privacy page covers the microphone, the Studio, visits and likes ([#2764](https://github.com/perminder-klair/subwave/issues/2764)) ([8050304](https://github.com/perminder-klair/subwave/commit/80503049fe140ee97e7f09205e88fc6271995e38))


### Refactors

* **stems:** read the one Stem mixes switch everywhere ([#2661](https://github.com/perminder-klair/subwave/issues/2661)) ([#2824](https://github.com/perminder-klair/subwave/issues/2824)) ([fa9958e](https://github.com/perminder-klair/subwave/commit/fa9958ec6a169de63f5052b1883f3030d441e5b1))
* **stems:** remove the Legacy blend and pick-time stems ([#2661](https://github.com/perminder-klair/subwave/issues/2661)) ([#2796](https://github.com/perminder-klair/subwave/issues/2796)) ([81e3dbf](https://github.com/perminder-klair/subwave/commit/81e3dbf7eb4c4a1dd9ea28b84d8cc89c6e879ca3))
* **stems:** stop saving stems for whole tracks ([#2661](https://github.com/perminder-klair/subwave/issues/2661)) ([#2821](https://github.com/perminder-klair/subwave/issues/2821)) ([8f9b3b7](https://github.com/perminder-klair/subwave/commit/8f9b3b78b7d3f66b8d9e6f81bcc8a9ae74aa872f))

## [1.39.0](https://github.com/perminder-klair/subwave/compare/v1.38.0...v1.39.0) (2026-12-22)


### Features

* **admin:** explain stems, and show whether they work on your station ([#2725](https://github.com/perminder-klair/subwave/issues/2725)) ([4d375b3](https://github.com/perminder-klair/subwave/commit/4d375b34d5891a699205fa44e5a634be556782f0))
* **admin:** give dialog bars and section titles a fill, and refresh the input fields ([#2730](https://github.com/perminder-klair/subwave/issues/2730)) ([f411145](https://github.com/perminder-klair/subwave/commit/f411145fa443bca63eec8f4a6a3e593c9e82c85e))
* **admin:** make Manual voice DJ a talk desk, beside the booth log ([#2737](https://github.com/perminder-klair/subwave/issues/2737)) ([c71aa26](https://github.com/perminder-klair/subwave/commit/c71aa26166881976ebaf72d8d981dad527986d9a))
* **beat-grid:** a model register, so a model upgrade never drops stored grids ([#2678](https://github.com/perminder-klair/subwave/issues/2678)) ([1db9671](https://github.com/perminder-klair/subwave/commit/1db9671fd693b17a528279de0d65aa4c0cba891d))
* **imaging:** give running stations the bundled starter sounds, once ([#2732](https://github.com/perminder-klair/subwave/issues/2732)) ([a007c67](https://github.com/perminder-klair/subwave/commit/a007c67e0dd07a42c4ad335bd95203fe51268ea1))
* **imaging:** new bundled sounds for new and running stations ([#2728](https://github.com/perminder-klair/subwave/issues/2728)) ([b56077e](https://github.com/perminder-klair/subwave/commit/b56077e66154f8730df2305719fcae68091df9e6))
* **library:** add a 25 ms level series for waveforms that show hits ([#2691](https://github.com/perminder-klair/subwave/issues/2691)) ([#2697](https://github.com/perminder-klair/subwave/issues/2697)) ([17b2394](https://github.com/perminder-klair/subwave/commit/17b23941b754c744da45abdae98bddcd78e17e7b))
* **library:** ask again for original years no source knew ([#2681](https://github.com/perminder-klair/subwave/issues/2681)) ([#2695](https://github.com/perminder-klair/subwave/issues/2695)) ([39cf509](https://github.com/perminder-klair/subwave/commit/39cf50964b3197d46cc8f3a442682755efe36c04))
* **library:** one counts readout and a tidier jobs board ([#2731](https://github.com/perminder-klair/subwave/issues/2731)) ([9d90a42](https://github.com/perminder-klair/subwave/commit/9d90a42cc81a3f2950d33c550b54243743dc36e5))
* **mic:** talk over the music, the live mic with no hold ([#2684](https://github.com/perminder-klair/subwave/issues/2684)) ([#2692](https://github.com/perminder-klair/subwave/issues/2692)) ([4c52e20](https://github.com/perminder-klair/subwave/commit/4c52e209df3f34c404962c65baeec6e29701bc9d))
* **tagger:** ask the LLM again, after the analysis, about new tracks it could not tell ([#2662](https://github.com/perminder-klair/subwave/issues/2662)) ([1147a3a](https://github.com/perminder-klair/subwave/commit/1147a3a1b6293486545b62cd5ccea6516a4c1b41))
* **tts:** add PocketTTS official language selection and expanded voices ([#2667](https://github.com/perminder-klair/subwave/issues/2667)) ([4e49c35](https://github.com/perminder-klair/subwave/commit/4e49c35842290d1a72aaa4fa97ebb1a5ea35b975))
* **web:** a public changelog, set as a player-piano roll ([#2708](https://github.com/perminder-klair/subwave/issues/2708)) ([92979ad](https://github.com/perminder-klair/subwave/commit/92979ad192dd3cbcd0c8a76c41c4a450fcb581ad))
* **web:** glass touches in the admin, a tidier Dash, and the apps in the player's Appearance menu ([#2703](https://github.com/perminder-klair/subwave/issues/2703)) ([37a2868](https://github.com/perminder-klair/subwave/commit/37a2868b92239d6cea58383c8fda55ea00c04f22))
* **web:** make DJ Doc a 3D figure that looks at things, and show it on the landing page ([#2727](https://github.com/perminder-klair/subwave/issues/2727)) ([e4f9d68](https://github.com/perminder-klair/subwave/commit/e4f9d68415857b717a5eae83bd47a6b49dd16cd5))
* **web:** pick the voice the Test corrections sample is spoken in ([#2675](https://github.com/perminder-klair/subwave/issues/2675)) ([#2690](https://github.com/perminder-klair/subwave/issues/2690)) ([3643308](https://github.com/perminder-klair/subwave/commit/3643308118b4fb1be53512e993da7571a6155fca))
* **web:** redesign the landing page, add the Studio and download pages, set the news as a newspaper ([#2566](https://github.com/perminder-klair/subwave/issues/2566)) ([e72e263](https://github.com/perminder-klair/subwave/commit/e72e263ce2a201de02595314eef035e2deb8d9a7))
* **web:** show SUB/WAVE beside the version in the admin sidebar ([#2712](https://github.com/perminder-klair/subwave/issues/2712)) ([d0fd8b6](https://github.com/perminder-klair/subwave/commit/d0fd8b65e0158795d414a0c3f018ec3143cf618f))
* **web:** skin knobs, dials and faders work with mouse, touchpad and touch ([#2729](https://github.com/perminder-klair/subwave/issues/2729)) ([c7cb6ee](https://github.com/perminder-klair/subwave/commit/c7cb6ee815de806b4742781e6a1803e5444d1edd))
* **web:** the classic skin's deck glows with the waveform ([#2726](https://github.com/perminder-klair/subwave/issues/2726)) ([3cdc27c](https://github.com/perminder-klair/subwave/commit/3cdc27c1e47c5a7cb4db917c2b349a9220a6dced))


### Bug Fixes

* **admin:** keep a Mixing Desk decode going while a page still waits for it ([#2734](https://github.com/perminder-klair/subwave/issues/2734)) ([3004b4c](https://github.com/perminder-klair/subwave/commit/3004b4c566ebf328e9f109ff7291b246340b5c2a))
* **admin:** restore Mixing Desk workflow and clarify stem waveforms ([#2672](https://github.com/perminder-klair/subwave/issues/2672)) ([c7fb937](https://github.com/perminder-klair/subwave/commit/c7fb937cf61b5eb7446e5b125772b7b5654bfdbc))
* **analyzer:** library scans and improve Stem Beats preparation performance ([#2723](https://github.com/perminder-klair/subwave/issues/2723)) ([3bde616](https://github.com/perminder-klair/subwave/commit/3bde616bbe7f1366749029c67e62dc7ab6cc1536))
* **broadcast:** resume after Stop stream, and keep handoffs alive through a bad read ([#2698](https://github.com/perminder-klair/subwave/issues/2698)) ([4072dc1](https://github.com/perminder-klair/subwave/commit/4072dc1309f4b431b91d900417c134d35d28c590))
* **broadcast:** use native chained Ogg metadata for Opus and remove oggIcyMetadata toggle ([#2648](https://github.com/perminder-klair/subwave/issues/2648)) ([ba0f287](https://github.com/perminder-klair/subwave/commit/ba0f287bc760bc221632262fb9f6d0d7225913a5))
* **cli:** make failures fail, restarts take effect and --help safe ([#2704](https://github.com/perminder-klair/subwave/issues/2704)) ([d149b02](https://github.com/perminder-klair/subwave/commit/d149b023a9da2240417ed5baf1c82dd6571a251f))
* **controller:** an EPIPE on a child's stdin fails the line, not the controller ([#2714](https://github.com/perminder-klair/subwave/issues/2714)) ([27151b7](https://github.com/perminder-klair/subwave/commit/27151b70df283b942f13ec3f1624c4abd9818344)), closes [#2711](https://github.com/perminder-klair/subwave/issues/2711)
* **controller:** hold upstream deadlines over the reply body ([#2699](https://github.com/perminder-klair/subwave/issues/2699)) ([edd0216](https://github.com/perminder-klair/subwave/commit/edd0216ebac42e3c9d6c45dfe6dc2895ad815f1b))
* **controller:** keep state saves through a restart and a torn file ([#2700](https://github.com/perminder-klair/subwave/issues/2700)) ([07e0eb1](https://github.com/perminder-klair/subwave/commit/07e0eb18231c575e0d5c1ac82bc504a574fd4caf))
* **desk:** decode a track that has only a loudness curve when asked to ([#2735](https://github.com/perminder-klair/subwave/issues/2735)) ([#2736](https://github.com/perminder-klair/subwave/issues/2736)) ([9494f9d](https://github.com/perminder-klair/subwave/commit/9494f9df9858aea34d72b3e64d2e85d1ad328021))
* **dj:** keep the clock time out of show handoffs ([#2733](https://github.com/perminder-klair/subwave/issues/2733)) ([9382cca](https://github.com/perminder-klair/subwave/commit/9382cca1532b413d425ea748d6fc38dee780a916))
* **dj:** stop lines that answer no request from crediting one ([#2694](https://github.com/perminder-klair/subwave/issues/2694)) ([17dc9af](https://github.com/perminder-klair/subwave/commit/17dc9af1322310a1bd34ee771742a84c047508eb)), closes [#2644](https://github.com/perminder-klair/subwave/issues/2644)
* **docker:** give subwave-aio-cuda the CUDA onnxruntime wheel ([#2567](https://github.com/perminder-klair/subwave/issues/2567)) ([#2574](https://github.com/perminder-klair/subwave/issues/2574)) ([d52183d](https://github.com/perminder-klair/subwave/commit/d52183dbe28e7712b07cf8ef0fba5dd353920d92))
* **docker:** refuse a Node whose fetch can crash the controller ([#2739](https://github.com/perminder-klair/subwave/issues/2739)) ([#2740](https://github.com/perminder-klair/subwave/issues/2740)) ([1565785](https://github.com/perminder-klair/subwave/commit/15657851731eff48c48b02b8bda0e4b95f8c89f8))
* **llm:** retry OpenRouter requests without top_p when the model sets it itself ([#2645](https://github.com/perminder-klair/subwave/issues/2645)) ([0704fc6](https://github.com/perminder-klair/subwave/commit/0704fc6637a55ed435e5dac43d19679257c58b35))
* **picker:** ask the pool for a fresh artist before spacing yields ([#2688](https://github.com/perminder-klair/subwave/issues/2688)) ([#2693](https://github.com/perminder-klair/subwave/issues/2693)) ([898aecb](https://github.com/perminder-klair/subwave/commit/898aecbaf8e3c433ffa230e4b23d90544eebd2cd))
* **queue:** an overstated track length gives way to the decoded one ([#2664](https://github.com/perminder-klair/subwave/issues/2664)) ([ff76cc8](https://github.com/perminder-klair/subwave/commit/ff76cc88d81120e6119f1cc297ae7a9caed2408b))
* **router:** walk whole libraries, and stop slow reads holding up picks ([#2706](https://github.com/perminder-klair/subwave/issues/2706)) ([a084644](https://github.com/perminder-klair/subwave/commit/a0846442205c59dbc219e1c8e295779aa7144e9b))
* **shows:** judge filter coverage on the coast, in-order walks and artist episodes ([#2713](https://github.com/perminder-klair/subwave/issues/2713)) ([38ca42d](https://github.com/perminder-klair/subwave/commit/38ca42d53756d28f57745cb38cff6f9b5fbab651)), closes [#2709](https://github.com/perminder-klair/subwave/issues/2709)
* **shows:** judge filter coverage on the tracks a show can draw from ([#2710](https://github.com/perminder-klair/subwave/issues/2710)) ([c262bfe](https://github.com/perminder-klair/subwave/commit/c262bfe60cbc109f0b767caaa69c48621a5fda2d)), closes [#2701](https://github.com/perminder-klair/subwave/issues/2701)
* **stems:** the orphan list answers within the panel's deadline ([#2652](https://github.com/perminder-klair/subwave/issues/2652)) ([3b3c742](https://github.com/perminder-klair/subwave/commit/3b3c742390a1835344c4de844b9eecc27f70a6f3))
* **tts-heavy:** hold tokenizers below 1.0 for PocketTTS ([#2683](https://github.com/perminder-klair/subwave/issues/2683)) ([#2689](https://github.com/perminder-klair/subwave/issues/2689)) ([7f56464](https://github.com/perminder-klair/subwave/commit/7f56464e4239d7b125c465a77e1ba5a8eaede02b))


### Documentation

* **setup:** mention SUB/WAVE Cloud where the guide asks for a model ([#2677](https://github.com/perminder-klair/subwave/issues/2677)) ([bca36a5](https://github.com/perminder-klair/subwave/commit/bca36a50a32bcfa377d7f469f05c869d3dfe6e77))
* shorten CLAUDE.md, remove finished documents and fix stale instructions ([#2721](https://github.com/perminder-klair/subwave/issues/2721)) ([fb7779f](https://github.com/perminder-klair/subwave/commit/fb7779f86c8920ecf968a18552d40ff40556988b))

## [1.38.0](https://github.com/perminder-klair/subwave/compare/v1.37.0...v1.38.0) (2026-12-20)


### Features

* **admin:** the Mixing Desk and the Stems page ([801bb7e](https://github.com/perminder-klair/subwave/commit/801bb7ea4e6d4744bea576aa381cd3322e1ae106))
* **analyzer:** clip verifier core, metrics over one rendered stem clip ([#2636](https://github.com/perminder-klair/subwave/issues/2636)) ([#2642](https://github.com/perminder-klair/subwave/issues/2642)) ([21c746b](https://github.com/perminder-klair/subwave/commit/21c746b3066b33b0bae2eb8b31214d79e3adf219))
* **beat-grid:** store whole-track grids about 5x smaller, losslessly ([#2626](https://github.com/perminder-klair/subwave/issues/2626)) ([cbd8242](https://github.com/perminder-klair/subwave/commit/cbd8242d00bbb42d6c8d17d754472451460f24a6))
* **cli:** remove old SubWave images after an update ([#2608](https://github.com/perminder-klair/subwave/issues/2608)) ([#2612](https://github.com/perminder-klair/subwave/issues/2612)) ([4aee681](https://github.com/perminder-klair/subwave/commit/4aee68163f528962996d061e9a26feb8f1cbd2da))
* **library:** answer a replaced-file hold per signal, size or change time ([#2606](https://github.com/perminder-klair/subwave/issues/2606)) ([77928ad](https://github.com/perminder-klair/subwave/commit/77928ad53f50c30ae1848563e7aa4362be80e0fb))
* **liquidsoap:** build 2.4.6 from source with a fix to cross's partial frame ([97ac803](https://github.com/perminder-klair/subwave/commit/97ac803a534250600c2989e6ecf1ddaef02d1433))
* **liquidsoap:** the DJ Hot Mix mixer, inert until a seam is stamped ([#2633](https://github.com/perminder-klair/subwave/issues/2633)) ([967b101](https://github.com/perminder-klair/subwave/commit/967b10172ffa9ccd7e9638afe018e1f7d5772fbf))
* **llm:** a model per kind of call, on the primary and the backup leg ([#2565](https://github.com/perminder-klair/subwave/issues/2565)) ([6e76c6a](https://github.com/perminder-klair/subwave/commit/6e76c6ab4a4694a908067c013a280a50d143180a))
* **llm:** log cache-hit and reasoning tokens on every LLM record ([#2622](https://github.com/perminder-klair/subwave/issues/2622)) ([2998c64](https://github.com/perminder-klair/subwave/commit/2998c64b0ebb8d5db74e5e5d0bb62242bd44af36))
* **llm:** pause calls to a refused or failing provider ([#2616](https://github.com/perminder-klair/subwave/issues/2616)) ([234f8a8](https://github.com/perminder-klair/subwave/commit/234f8a89279c7e61afea744dcfad67415d564df2))
* **maintenance:** database maintenance from the CLI and the admin (report, rebuild, vacuum on restart) ([#2627](https://github.com/perminder-klair/subwave/issues/2627)) ([c627c8c](https://github.com/perminder-klair/subwave/commit/c627c8c8d5ed8ecd7300de32cfb0ad86e18c812a))
* **music-source:** a Source tab that says what a switch does, and the way back ([#2649](https://github.com/perminder-klair/subwave/issues/2649)) ([4060cf8](https://github.com/perminder-klair/subwave/commit/4060cf815bd4dcd21b29c6bc9c73f8a20935192f))
* **music-source:** Install a plugin as a button and a modal; Source channels leads the tabs ([#2651](https://github.com/perminder-klair/subwave/issues/2651)) ([a7519d8](https://github.com/perminder-klair/subwave/commit/a7519d87ba7dbf15be239d7a80d3c675eb2f0068))
* **music-source:** install a source plugin from the admin page, after review ([#2650](https://github.com/perminder-klair/subwave/issues/2650)) ([61c56c5](https://github.com/perminder-klair/subwave/commit/61c56c576d0e5061a7f2db198a1be8bad7de2ff5))
* **onboarding:** the wizard as a sound check, with a cloud or self-hosted brain ([#2631](https://github.com/perminder-klair/subwave/issues/2631)) ([9951a09](https://github.com/perminder-klair/subwave/commit/9951a09eaa992ed234d862c19db6d0c9a5afffb1))
* **stems:** measure every rendered stem clip with the verifier, log only ([#2636](https://github.com/perminder-klair/subwave/issues/2636) step 1) ([#2654](https://github.com/perminder-klair/subwave/issues/2654)) ([85f47e3](https://github.com/perminder-klair/subwave/commit/85f47e3978ab27814e66b3ff437f9a60bda55890))
* **stems:** New Style Stems, Stem Beats and the New Style Stem Blend ([#2598](https://github.com/perminder-klair/subwave/issues/2598)) ([68af77f](https://github.com/perminder-klair/subwave/commit/68af77f403165f7b2f2343188dada1b6dd7b1678))
* **transitions:** washout echo tail, equal-power blend and loop, bar-snapped lengths ([#2625](https://github.com/perminder-klair/subwave/issues/2625)) ([f9e8be4](https://github.com/perminder-klair/subwave/commit/f9e8be43fbf40d8931656f9da1550a2e8b94cd9d))
* **web:** Dash rows line up again; segments become a strip with the skills; requests span the card ([#2615](https://github.com/perminder-klair/subwave/issues/2615)) ([c3c6006](https://github.com/perminder-klair/subwave/commit/c3c6006ba859398f6200410dd8df80577776328e))
* **web:** Glass skin kicks with the track, reads lyrics through the lens, and dives ([#2663](https://github.com/perminder-klair/subwave/issues/2663)) ([3909b11](https://github.com/perminder-klair/subwave/commit/3909b11f6ea8c553fb34fad8242a221e833b00a9))
* **web:** Glass skin replaces Subamp, with Liquid Glass in the admin ([#2646](https://github.com/perminder-klair/subwave/issues/2646)) ([f38ded4](https://github.com/perminder-klair/subwave/commit/f38ded4d3b966deade2a7a4fd3691e8fb4b83fab))


### Bug Fixes

* **admin:** Music source opens inside Settings, and This week's masthead joins its panel ([#2551](https://github.com/perminder-klair/subwave/issues/2551)) ([544766e](https://github.com/perminder-klair/subwave/commit/544766e52f18f908d999b64595d7a61572e67394))
* **admin:** put the Pair-aware transitions toggle back in Settings → Stems ([6fe0457](https://github.com/perminder-klair/subwave/commit/6fe045701c37e44c285d6828c6faae6289b6f66e))
* **admin:** whole-track grids can be turned off again from the Library ([8b2d633](https://github.com/perminder-klair/subwave/commit/8b2d633b67b4ee01fb75afbf34eec4d6ce9a0be1))
* **analyzer:** Improve librosa BPM accuracy with Track, Head and Tail readings ([#2618](https://github.com/perminder-klair/subwave/issues/2618)) ([f373ef8](https://github.com/perminder-klair/subwave/commit/f373ef834fd8dc573d7ae7cc4faf710162962989))
* **controller:** remember a refused Last.fm key for the process, and point stations without Pro at Discogs ([#2604](https://github.com/perminder-klair/subwave/issues/2604)) ([100998b](https://github.com/perminder-klair/subwave/commit/100998b6572242cfdb614cbae654fdef7721a978)), closes [#2401](https://github.com/perminder-klair/subwave/issues/2401)
* **docker:** pin the bundled Piper voice to a revision the 2023 binary can load ([#2623](https://github.com/perminder-klair/subwave/issues/2623)) ([#2628](https://github.com/perminder-klair/subwave/issues/2628)) ([d0287e6](https://github.com/perminder-klair/subwave/commit/d0287e6560a75d063cbd8574182c0e91a2e0478f))
* **grid:** a recording with no beats is a sparse whole-track grid, not a failure ([#2609](https://github.com/perminder-klair/subwave/issues/2609)) ([c43e440](https://github.com/perminder-klair/subwave/commit/c43e4407a59fcb8c0f8240bb0bf4764c319e71f1))
* **library:** a heart press shows at once on every list, not after a refresh ([#2620](https://github.com/perminder-klair/subwave/issues/2620)) ([00b379e](https://github.com/perminder-klair/subwave/commit/00b379e4412998d76759b13085bd3fd60ce71ac5))
* **llm:** a silent primary times out to the backup, sent at most twice in all ([#2621](https://github.com/perminder-klair/subwave/issues/2621)) ([70d8338](https://github.com/perminder-klair/subwave/commit/70d8338c8436dbd09ecf8e8b56c1e37e67985f79))
* **llm:** turn thinking off on Ollama behind an OpenAI-compatible leg ([#2575](https://github.com/perminder-klair/subwave/issues/2575)) ([#2605](https://github.com/perminder-klair/subwave/issues/2605)) ([bb176a6](https://github.com/perminder-klair/subwave/commit/bb176a62a1c6d1d462020b7a6cd429e3f8de26f3))
* **queue:** drop a request intro that names a track a queue edit removed ([#2602](https://github.com/perminder-klair/subwave/issues/2602)) ([7de6bb2](https://github.com/perminder-klair/subwave/commit/7de6bb214bffb22bb1707bdba4e5524938213eac)), closes [#2595](https://github.com/perminder-klair/subwave/issues/2595)
* **queue:** judge a request intro against every row its prompt saw ([#2610](https://github.com/perminder-klair/subwave/issues/2610)) ([#2613](https://github.com/perminder-klair/subwave/issues/2613)) ([0e26c0d](https://github.com/perminder-klair/subwave/commit/0e26c0d792de20213fca56f33f8e4ab5dd7071c7))
* **queue:** judge a request intro against the row its prompt saw ([#2607](https://github.com/perminder-klair/subwave/issues/2607)) ([#2611](https://github.com/perminder-klair/subwave/issues/2611)) ([c006efd](https://github.com/perminder-klair/subwave/commit/c006efd9fb757ca52b69653acf84f1477b1f20d0))
* **request:** a named song or artist the library lacks ends as no-match in the agent lane too ([#2552](https://github.com/perminder-klair/subwave/issues/2552), [#2614](https://github.com/perminder-klair/subwave/issues/2614)) ([#2630](https://github.com/perminder-klair/subwave/issues/2630)) ([b1c83a2](https://github.com/perminder-klair/subwave/commit/b1c83a29138c3676adb9902eb1f389bfe68af59f))
* **stations:** a stem cache that is its own mount stays in use across the conversion ([#2624](https://github.com/perminder-klair/subwave/issues/2624)) ([#2629](https://github.com/perminder-klair/subwave/issues/2629)) ([eb42663](https://github.com/perminder-klair/subwave/commit/eb42663aec6859b9c2644c049a54288937f3243f))


### Reverts

* "fix(analyzer): Improve librosa BPM accuracy with Track, Head and Tail readings ([#2618](https://github.com/perminder-klair/subwave/issues/2618))" ([#2635](https://github.com/perminder-klair/subwave/issues/2635)) ([c1ec885](https://github.com/perminder-klair/subwave/commit/c1ec8859f215fd0407b5e6502e8a62d0da65e7e7))


### Documentation

* **liquidsoap:** the images build 2.4.6 with cross.patch, and what it measured ([b994874](https://github.com/perminder-klair/subwave/commit/b99487436d76b002582042047c1afbb83127381a))

## [1.37.0](https://github.com/perminder-klair/subwave/compare/v1.36.0...v1.37.0) (2026-12-15)


### Features

* **analysis:** measure the whole file by default ([#2588](https://github.com/perminder-klair/subwave/issues/2588)) ([cf716c0](https://github.com/perminder-klair/subwave/commit/cf716c068f9f71d3a4ff3df312079d08c56b5287))
* **library:** one tagger dialog, a status list, grouped tabs and a jobs board ([#2591](https://github.com/perminder-klair/subwave/issues/2591)) ([9e44b90](https://github.com/perminder-klair/subwave/commit/9e44b900e5d22002bd9daff069ac6978e83d03c4))
* **observatory:** live layer, station history, lasso sets and a shareable view ([#2593](https://github.com/perminder-klair/subwave/issues/2593)) ([61c3a9a](https://github.com/perminder-klair/subwave/commit/61c3a9aa573a9262cfeeaaa13d94f6a1ae5d7938))
* **onboarding:** analyse the library when setup finishes, whole-file loudness included ([#2572](https://github.com/perminder-klair/subwave/issues/2572)) ([1027e6c](https://github.com/perminder-klair/subwave/commit/1027e6c6fa81483551a4faa2f25ee4867a097969))
* **peaks:** publish the on-air track's bars for listener players ([#2587](https://github.com/perminder-klair/subwave/issues/2587)) ([0433a9d](https://github.com/perminder-klair/subwave/commit/0433a9dd3fb108c4b4b1a9b101c562616b6663a0))
* **personas:** generate avatars with Winkfold, drawn in the browser ([#2582](https://github.com/perminder-klair/subwave/issues/2582)) ([fc0efbc](https://github.com/perminder-klair/subwave/commit/fc0efbccf0a7d69f08a00381c4a150a724134d82))
* **playlists:** a crate of every playlist and a set editor that hears the seams ([#2592](https://github.com/perminder-klair/subwave/issues/2592)) ([80d73c6](https://github.com/perminder-klair/subwave/commit/80d73c65548954113e4da1f4aea2dc08767bbe09))
* **seam-read:** list every spoken clip that aired lately, with who spoke ([#2581](https://github.com/perminder-klair/subwave/issues/2581)) ([4c90db5](https://github.com/perminder-klair/subwave/commit/4c90db5ea090188890db6cd99a6b556378a02673))
* **search:** send a code-written objective to Keenable ([#2573](https://github.com/perminder-klair/subwave/issues/2573)) ([ccffe38](https://github.com/perminder-klair/subwave/commit/ccffe38b194012e0b84972d2f9d1c7e260d7a6cc))
* **settings:** turn on five recommended defaults, once, for every station ([#2589](https://github.com/perminder-klair/subwave/issues/2589)) ([f5c09ce](https://github.com/perminder-klair/subwave/commit/f5c09ce86d48351c6ab610093ac6e2335cf32a8f))
* **web:** badge the vocal verdict both ways in the Library and the playlist builder ([#2563](https://github.com/perminder-klair/subwave/issues/2563)) ([88aad5c](https://github.com/perminder-klair/subwave/commit/88aad5c40f19260ec6571caf3f2ce4b1aab40073))
* **webhooks:** track.like event for listener and operator hearts ([#2596](https://github.com/perminder-klair/subwave/issues/2596)) ([1fb7358](https://github.com/perminder-klair/subwave/commit/1fb73584ba12e65cfbdf1a3039b0b098f05631ce))
* **web:** redesign the Dash and trim admin helper text ([#2568](https://github.com/perminder-klair/subwave/issues/2568)) ([c668ea8](https://github.com/perminder-klair/subwave/commit/c668ea81ca05a7f76d57d9922ab3a5917ca5bd7b))


### Bug Fixes

* **backup:** stream the archive so a library.db past 2 GiB backs up and restores ([#2597](https://github.com/perminder-klair/subwave/issues/2597)) ([6bd7f2e](https://github.com/perminder-klair/subwave/commit/6bd7f2ea7bb199a0e56fa0a3aed15cd2fc400303))
* **llm:** Cheaper Inference turns reasoning off for every vendor's model, not only OpenAI's ([#2564](https://github.com/perminder-klair/subwave/issues/2564)) ([2d86ca1](https://github.com/perminder-klair/subwave/commit/2d86ca1cc317fedebcc6672ca82d8815e39cfaf2))
* **llm:** Requesty turns reasoning off with 'none', never 'minimal' ([#2555](https://github.com/perminder-klair/subwave/issues/2555)) ([91fafe8](https://github.com/perminder-klair/subwave/commit/91fafe8dce9525a33df5394d692f50dea3ae8333))
* **onboarding:** say why the LLM can't be reached, and test it before leaving the step ([#2571](https://github.com/perminder-klair/subwave/issues/2571)) ([377c57c](https://github.com/perminder-klair/subwave/commit/377c57c8ee45602693d3653fdb3c1253d5871376))
* **picker:** take a one-candidate guard re-pick without a model call, and cap runaway pick notes ([#2547](https://github.com/perminder-klair/subwave/issues/2547)) ([42d2a65](https://github.com/perminder-klair/subwave/commit/42d2a65025a30ea4b16adfa919fcc83a1269b2a7))
* **seam-read:** carry the library's BPM and key for queued tracks ([#2586](https://github.com/perminder-klair/subwave/issues/2586)) ([2d7c3e9](https://github.com/perminder-klair/subwave/commit/2d7c3e9426f4ad25111c6a89fb12fa58598bb3ef))
* **settings:** persist live mic values in DJ Behaviour ([#2583](https://github.com/perminder-klair/subwave/issues/2583)) ([2b6bd2d](https://github.com/perminder-klair/subwave/commit/2b6bd2d0acd4886007f0a7adb6f59949adb3cfc4))


### Documentation

* **config:** NO_REPEAT_WINDOW seeds the default, the saved setting wins ([#2590](https://github.com/perminder-klair/subwave/issues/2590)) ([bbf6478](https://github.com/perminder-klair/subwave/commit/bbf64785bb6acf003dcad3a022c93cef59e55044))
* **connect:** catalogue the queue edits and every /state field ([#2570](https://github.com/perminder-klair/subwave/issues/2570)) ([6431427](https://github.com/perminder-klair/subwave/commit/6431427aa7d6e8272bdb0acbe87ac4c7d6b948e0)), closes [#2550](https://github.com/perminder-klair/subwave/issues/2550)
* **news:** dispatches for 1.36, the operator desk and Alexa ([#2569](https://github.com/perminder-klair/subwave/issues/2569)) ([df3d551](https://github.com/perminder-klair/subwave/commit/df3d551fe3edac3035cf2fc75b2274d2eeb569ff))

## [1.36.0](https://github.com/perminder-klair/subwave/compare/v1.35.0...v1.36.0) (2026-12-12)


### Features

* **alexa:** add self-hosted Alexa connection ([#2048](https://github.com/perminder-klair/subwave/issues/2048)) ([b5837ff](https://github.com/perminder-klair/subwave/commit/b5837ff4783556c9c16851a8a61e90771dae85e4))
* **cli:** add status --json and a Cloudflare Tunnel command ([#2447](https://github.com/perminder-klair/subwave/issues/2447)) ([93e9e4f](https://github.com/perminder-klair/subwave/commit/93e9e4f96d73612aed0b8e0fdca0d54c98fc1851))
* **cli:** subwave stop --yes skips the confirmation ([#2557](https://github.com/perminder-klair/subwave/issues/2557)) ([fe87567](https://github.com/perminder-klair/subwave/commit/fe87567c202bc883db5593b8d3da669c9d47690a))
* **controller:** a booth line when the operator queues a track or a block ([#2495](https://github.com/perminder-klair/subwave/issues/2495)) ([365573b](https://github.com/perminder-klair/subwave/commit/365573bab0791a37f8336454d39321995b6d6f68))
* **controller:** add an admin seam read, GET /dj/seam ([#2469](https://github.com/perminder-klair/subwave/issues/2469)) ([d8d19aa](https://github.com/perminder-klair/subwave/commit/d8d19aab7fd3fbfb5d17f55c733fb8fc93038891))
* **controller:** ask a MusicBrainz mirror for original years ([#2451](https://github.com/perminder-klair/subwave/issues/2451)) ([aaca53c](https://github.com/perminder-klair/subwave/commit/aaca53c7072e60e601b56bd15bf683eb96d15faf))
* **controller:** co-hosted skills take a pauseTalk show's silent break ([#2435](https://github.com/perminder-klair/subwave/issues/2435)) ([#2535](https://github.com/perminder-klair/subwave/issues/2535)) ([0c4e501](https://github.com/perminder-klair/subwave/commit/0c4e501cc8c4dafd1a42ff2d793684830d9431e1))
* **controller:** fade out now (S7) ([#2492](https://github.com/perminder-klair/subwave/issues/2492)) ([f898dbc](https://github.com/perminder-klair/subwave/commit/f898dbcb814f4356eea7ff7392bce6184dd70208))
* **controller:** keep words from another writing system off air ([#2432](https://github.com/perminder-klair/subwave/issues/2432)) ([7a4e0ee](https://github.com/perminder-klair/subwave/commit/7a4e0ee833f081d4a3f5a42b183e288ed8885b85))
* **controller:** let the operator's transition ask land one seam ahead ([#2515](https://github.com/perminder-klair/subwave/issues/2515)) ([d7cc312](https://github.com/perminder-klair/subwave/commit/d7cc31236b6e6720d1d9f253c803db1671e8fa9a))
* **controller:** operator presses in the booth feed ([#2475](https://github.com/perminder-klair/subwave/issues/2475)) ([dc820e8](https://github.com/perminder-klair/subwave/commit/dc820e8a622de76b6c7372583c4545a31f43434d)), closes [#2485](https://github.com/perminder-klair/subwave/issues/2485)
* **controller:** operator tokens with scopes, and pairing with a code (S6) ([#2500](https://github.com/perminder-klair/subwave/issues/2500)) ([ea7f077](https://github.com/perminder-klair/subwave/commit/ea7f0770b2a9f6656e4bcf584a6336aa08e16073))
* **controller:** operator transition ask on the next seam (POST /dj/seam/ask) ([#2512](https://github.com/perminder-klair/subwave/issues/2512)) ([0197d62](https://github.com/perminder-klair/subwave/commit/0197d62d4ae25e5d4d71d1093698c8dc049344b1))
* **controller:** operator-queued tracks air as source 'operator' ([#2494](https://github.com/perminder-klair/subwave/issues/2494)) ([07402c8](https://github.com/perminder-klair/subwave/commit/07402c8159788e376338e7ba0ce066d4bbdda95a))
* **controller:** persisted station mode (auto / assist / manual) ([#2473](https://github.com/perminder-klair/subwave/issues/2473)) ([5c562ab](https://github.com/perminder-klair/subwave/commit/5c562ab7943369538e57d8e78121df3025615e7e))
* **controller:** place a say, segment or skill before a queued track ([#2520](https://github.com/perminder-klair/subwave/issues/2520)) ([522f4d5](https://github.com/perminder-klair/subwave/commit/522f4d5b2575906ec95f9ad332e626d2876b8ad3))
* **controller:** place a voice drop between two queued tracks (S4) ([#2499](https://github.com/perminder-klair/subwave/issues/2499)) ([a603cd8](https://github.com/perminder-klair/subwave/commit/a603cd84ffe9956026dd81533e6e0ad60959e65d))
* **controller:** queue editing with a revision (S2) ([#2486](https://github.com/perminder-klair/subwave/issues/2486)) ([fc571ef](https://github.com/perminder-klair/subwave/commit/fc571ef44328bc81c073487b70e67144f6208b20))
* **controller:** return to Auto when the DJ stops driving (S19) ([#2474](https://github.com/perminder-klair/subwave/issues/2474)) ([90891d3](https://github.com/perminder-klair/subwave/commit/90891d344fe594c227fb4ef8342bbe0749afa300))
* **controller:** voice drops, the operator's own recording on air (S4) ([#2497](https://github.com/perminder-klair/subwave/issues/2497)) ([86f52a1](https://github.com/perminder-klair/subwave/commit/86f52a15a7a2d2904493752720dab1154ccb117f))
* **library:** album and artist endpoints for the operator Library ([#2464](https://github.com/perminder-klair/subwave/issues/2464)) ([e123107](https://github.com/perminder-klair/subwave/commit/e123107b78b402fa03e76e6dfb6f8b9331b0c99a))
* **library:** Discogs genres and styles as an opt-in crowd tag source ([#2478](https://github.com/perminder-klair/subwave/issues/2478)) ([3112aae](https://github.com/perminder-klair/subwave/commit/3112aaefdcfc9da94e63071c686d5befb94cf04b))
* **library:** like flags on album, artist and Mixes rows; one row per recording in Mixes ([#2470](https://github.com/perminder-klair/subwave/issues/2470)) ([7d65435](https://github.com/perminder-klair/subwave/commit/7d654353699794ad3405f022ef329d8cd63bae28))
* **library:** liked and explicit flags, tempo counts, and sign-in tries left for the operator Library ([#2467](https://github.com/perminder-klair/subwave/issues/2467)) ([b27d0e1](https://github.com/perminder-klair/subwave/commit/b27d0e106a80484a422e719efc23aa0e0ab995f4))
* **library:** rank what mixes after a track by tempo and key ([#2468](https://github.com/perminder-klair/subwave/issues/2468)) ([80059e4](https://github.com/perminder-klair/subwave/commit/80059e447d0bbddecf07e120769c5f13bc8def87))
* **library:** track peaks for the waveform scrubber ([#2466](https://github.com/perminder-klair/subwave/issues/2466)) ([6173858](https://github.com/perminder-klair/subwave/commit/617385855d59f73ff2384f73c55c4b7c6fd876ed))
* **library:** Tracks &gt; All lists every recent album, a page of whole albums at a time ([#2452](https://github.com/perminder-klair/subwave/issues/2452)) ([969e090](https://github.com/perminder-klair/subwave/commit/969e09010c9cd6af11558cc299b353a61844109e))
* **llm:** support reasoning_effort for hosted proxy Gemini models ([#2450](https://github.com/perminder-klair/subwave/issues/2450)) ([c7c48c9](https://github.com/perminder-klair/subwave/commit/c7c48c9d9cbe28f69f5422a8b762dca29803affc))
* **mixer:** add opt-in whole-track Beat This grids ([#2496](https://github.com/perminder-klair/subwave/issues/2496)) ([3dda4db](https://github.com/perminder-klair/subwave/commit/3dda4db7f9d1b9a34f35e1956b78178862290ee2))
* **shows:** a show can close listener requests ([#2481](https://github.com/perminder-klair/subwave/issues/2481)) ([2db27a4](https://github.com/perminder-klair/subwave/commit/2db27a4a935bfc4abca851e072dd75b1ca0c2225))
* **stats:** price LLM usage from the models.dev catalogue ([#2442](https://github.com/perminder-klair/subwave/issues/2442)) ([403b512](https://github.com/perminder-klair/subwave/commit/403b5122d464b9da6d2ecdb2a2abd0d78f326668))
* **tts-heavy:** publish a CUDA image for Chatterbox ([#2527](https://github.com/perminder-klair/subwave/issues/2527)) ([#2537](https://github.com/perminder-klair/subwave/issues/2537)) ([c2be769](https://github.com/perminder-klair/subwave/commit/c2be7693f57b857929c5ea85f50d352d3e0406fa))
* **tts:** opt-in persona language code for openai-compatible servers ([#2534](https://github.com/perminder-klair/subwave/issues/2534)) ([c8151da](https://github.com/perminder-klair/subwave/commit/c8151da6fd6a1cc5751c205fc5327ad2343e3601))
* **tty:** rebuild the TTY skin's console face on tui ([#2490](https://github.com/perminder-klair/subwave/issues/2490)) ([1abb349](https://github.com/perminder-klair/subwave/commit/1abb3496c43ff97c8521fa80061962c3cfbb2aa3))
* **web:** a Seams card on the Dash, with the operator's transition ask ([#2530](https://github.com/perminder-klair/subwave/issues/2530)) ([f056629](https://github.com/perminder-klair/subwave/commit/f05662922bfaba49564ec1029afd55845420cc2a))
* **web:** Albums, Artists and Mixes in the Library, and a waveform preview ([#2531](https://github.com/perminder-klair/subwave/issues/2531)) ([600f88d](https://github.com/perminder-klair/subwave/commit/600f88d7e74e7d6a779f110f6796369ccee4eb48))
* **web:** queue editing on the Dash (play next, move, clear) ([#2529](https://github.com/perminder-klair/subwave/issues/2529)) ([034e2eb](https://github.com/perminder-klair/subwave/commit/034e2eb5a2683ec84cd605852404925b6fc470ba))


### Bug Fixes

* **admin:** Dash Steer and Takeover duration controls match the other segmented controls ([#2533](https://github.com/perminder-klair/subwave/issues/2533)) ([4948fd5](https://github.com/perminder-klair/subwave/commit/4948fd5fdb6c49277ab048dc3a77cac5e20d4933))
* **broadcast:** a DJ never names another station presenter as the voice on air ([#2454](https://github.com/perminder-klair/subwave/issues/2454)) ([02b1a86](https://github.com/perminder-klair/subwave/commit/02b1a8614610b6d1f4eb2f454f5330ee880e347e))
* **cli:** give each tunnel listener their own address ([#2506](https://github.com/perminder-klair/subwave/issues/2506)) ([045ec9f](https://github.com/perminder-klair/subwave/commit/045ec9f989f9d3fc2b860b2896121a4081e16d8f))
* **cli:** sign the macOS binaries again so macOS 27 runs them ([#2559](https://github.com/perminder-klair/subwave/issues/2559)) ([c649d96](https://github.com/perminder-klair/subwave/commit/c649d96ed5206a1be4cb59fe13f9bb8c1b47a948))
* **controller:** count the clock from when a track is heard after a jingle ([#2519](https://github.com/perminder-klair/subwave/issues/2519)) ([#2522](https://github.com/perminder-klair/subwave/issues/2522)) ([4f0bfdb](https://github.com/perminder-klair/subwave/commit/4f0bfdbd17844a03ffdab25df971a1f0f3d878ef))
* **controller:** forecast airsAt as the fade-start, one overlap per seam ([#2472](https://github.com/perminder-klair/subwave/issues/2472)) ([11ea478](https://github.com/perminder-klair/subwave/commit/11ea478afc797458a86632d09a90dc2ac8195441))
* **controller:** give date prompts and date-subject skill data the station year ([#2505](https://github.com/perminder-klair/subwave/issues/2505)) ([aec5493](https://github.com/perminder-klair/subwave/commit/aec5493c845e44c421b388f2193ef39de457eea2))
* **controller:** hold an unarmed pause-and-talk break for the next push ([#2460](https://github.com/perminder-klair/subwave/issues/2460)) ([f206930](https://github.com/perminder-klair/subwave/commit/f2069302bef35f221665205216a9d5ef514945bd)), closes [#2440](https://github.com/perminder-klair/subwave/issues/2440)
* **controller:** keep the agent's tool list stable on local Ollama ([#2509](https://github.com/perminder-klair/subwave/issues/2509)) ([d08a969](https://github.com/perminder-klair/subwave/commit/d08a969df9eacec03a1da8278fde6f23817269fc))
* **controller:** keep the genre-run guard on during sonic journeys ([#2507](https://github.com/perminder-klair/subwave/issues/2507)) ([c204e4d](https://github.com/perminder-klair/subwave/commit/c204e4d5e15c716bbe49d7d78d605b823c3c0705))
* **controller:** keep the internal period label out of spoken prompts ([#2458](https://github.com/perminder-klair/subwave/issues/2458)) ([c3fb33f](https://github.com/perminder-klair/subwave/commit/c3fb33f20b90c3255c4af2c5d1859c4385030590)), closes [#2410](https://github.com/perminder-klair/subwave/issues/2410)
* **controller:** lapse a seam ask on every queue edit, a remove included ([#2518](https://github.com/perminder-klair/subwave/issues/2518)) ([#2523](https://github.com/perminder-klair/subwave/issues/2523)) ([b2ccd91](https://github.com/perminder-klair/subwave/commit/b2ccd9127da67a511e65ef734fd6dcb1d608c744))
* **controller:** no bed for a link whose clock has already drifted ([#2525](https://github.com/perminder-klair/subwave/issues/2525)) ([#2526](https://github.com/perminder-klair/subwave/issues/2526)) ([b2dccfd](https://github.com/perminder-klair/subwave/commit/b2dccfde06a4fd0541351a447b05310bcdcad299))
* **controller:** queue edits refused as committed on rows nowhere near air ([#2493](https://github.com/perminder-klair/subwave/issues/2493)) ([db4a451](https://github.com/perminder-klair/subwave/commit/db4a451808dd02f238c4fe09b814f3fe0f394d20))
* **controller:** require an energy in every tag answer, never store a null one ([#2504](https://github.com/perminder-klair/subwave/issues/2504)) ([739f2e2](https://github.com/perminder-klair/subwave/commit/739f2e2f883fc8390808a3a00a80a357155254d6))
* **controller:** retake due tails once their edges are measured, and say whole-file support from the local probe ([#2508](https://github.com/perminder-klair/subwave/issues/2508)) ([e10dc2b](https://github.com/perminder-klair/subwave/commit/e10dc2b0525a962f638c3035e074bc1ba331bd7e))
* **controller:** stop Last.fm tag lookups at a refused key and say why once ([#2477](https://github.com/perminder-klair/subwave/issues/2477)) ([797b4a8](https://github.com/perminder-klair/subwave/commit/797b4a88026d9002aaf14603f58a0b340863ed39))
* **controller:** the seam read carries a spoken clip's measured length ([#2516](https://github.com/perminder-klair/subwave/issues/2516)) ([d44e3b0](https://github.com/perminder-klair/subwave/commit/d44e3b03cc2e5460e25378dc2ac3fd3f9b0deaae))
* **controller:** the seam read says how long a bed, a pause-and-talk break and a sound effect play ([#2524](https://github.com/perminder-klair/subwave/issues/2524)) ([8d2e835](https://github.com/perminder-klair/subwave/commit/8d2e835d81e45c5dae2d4502ee7eb871eb33b2e2)), closes [#2517](https://github.com/perminder-klair/subwave/issues/2517)
* **controller:** voice drop follow-ups: voice level, station faults, length message ([#2498](https://github.com/perminder-klair/subwave/issues/2498)) ([38aa329](https://github.com/perminder-klair/subwave/commit/38aa3299100c51c0973a0c97f77deb7e31adfaa4))
* **controller:** work out darkness from the sun, not the cached is_day ([#2459](https://github.com/perminder-klair/subwave/issues/2459)) ([3210336](https://github.com/perminder-klair/subwave/commit/32103367aa6a01e28b100ffedd39ff02b8a30c2c)), closes [#2433](https://github.com/perminder-klair/subwave/issues/2433)
* **covers:** never trust a missing or empty cover answer, and heal stuck covers in the player and the Library ([#2476](https://github.com/perminder-klair/subwave/issues/2476)) ([43fbaa9](https://github.com/perminder-klair/subwave/commit/43fbaa9b85c1fd048b3a75122588f348e61e1305))
* **dj:** count dated skill data and release years from the station date ([#2513](https://github.com/perminder-klair/subwave/issues/2513)) ([#2540](https://github.com/perminder-klair/subwave/issues/2540)) ([2c01c24](https://github.com/perminder-klair/subwave/commit/2c01c244c7d6b730f6e6a17699be42978a3e74a2))
* **liquidsoap:** air a sound effect at its own level ([#1689](https://github.com/perminder-klair/subwave/issues/1689)) ([#2514](https://github.com/perminder-klair/subwave/issues/2514)) ([20525ad](https://github.com/perminder-klair/subwave/commit/20525ad330c5988fab4f8585df4c2c3c6a366f21))
* **liquidsoap:** keep /stream.flac connected during idle ([#2444](https://github.com/perminder-klair/subwave/issues/2444)) ([b7e00c4](https://github.com/perminder-klair/subwave/commit/b7e00c4e1783faf9b06b3cd955dda338481ec041))
* **llm:** one Ollama cloud check for num_ctx and the tool list ([#2513](https://github.com/perminder-klair/subwave/issues/2513)) ([#2539](https://github.com/perminder-klair/subwave/issues/2539)) ([3aceec8](https://github.com/perminder-klair/subwave/commit/3aceec81e1a7f4caaeee6fe5232e1311af530415))
* **llm:** stop the AI SDK printing each call's warnings to the console ([#2479](https://github.com/perminder-klair/subwave/issues/2479)) ([66ab0fa](https://github.com/perminder-klair/subwave/commit/66ab0fa057fd891254a33899b1747c1d9dbacd85))
* **picker:** read a mirror row's genres from the row in hand ([#2513](https://github.com/perminder-klair/subwave/issues/2513)) ([#2538](https://github.com/perminder-klair/subwave/issues/2538)) ([8d1132c](https://github.com/perminder-klair/subwave/commit/8d1132ca0518f6bb8d332cb8c71f8b9838ae7197))
* **prompts:** give the full date only to the hourly time check ([#2456](https://github.com/perminder-klair/subwave/issues/2456)) ([27cbd06](https://github.com/perminder-klair/subwave/commit/27cbd06a82163b8344fda80a4a83f4ccba330f43))
* **prompts:** station IDs see their own recent openings ([#2455](https://github.com/perminder-klair/subwave/issues/2455)) ([85b0daa](https://github.com/perminder-klair/subwave/commit/85b0daa8873f73467f09537e291844e904315050))
* **request:** stop a named request once the exact recording is found ([#2528](https://github.com/perminder-klair/subwave/issues/2528)) ([f6686b1](https://github.com/perminder-klair/subwave/commit/f6686b1c58c3a46ac470b149126cbb729cda9c5f))
* **request:** unify multilingual song resolution ([#2069](https://github.com/perminder-klair/subwave/issues/2069)) ([bb4ae44](https://github.com/perminder-klair/subwave/commit/bb4ae446ab3b5776a2da86a1c424ab477dfa8cc8))
* **tts-heavy:** name a CPU-only torch when CUDA is requested ([#2527](https://github.com/perminder-klair/subwave/issues/2527)) ([#2536](https://github.com/perminder-klair/subwave/issues/2536)) ([3252b26](https://github.com/perminder-klair/subwave/commit/3252b2687074d626450caa13ebc1b9588af2d698))
* **tunnel:** run cloudflared on a network it shares only with Caddy ([#2513](https://github.com/perminder-klair/subwave/issues/2513)) ([#2541](https://github.com/perminder-klair/subwave/issues/2541)) ([60f50d9](https://github.com/perminder-klair/subwave/commit/60f50d9902e8c8e60fdf42c134366a85d5588e8a))
* **web:** refresh the Seams card after a queue edit ([#2532](https://github.com/perminder-klair/subwave/issues/2532)) ([f7ac1de](https://github.com/perminder-klair/subwave/commit/f7ac1deb7741370eea5d31e6c19beaee780e2fd3))
* **web:** sync the Drift press-run plate with the skin registry ([#2510](https://github.com/perminder-klair/subwave/issues/2510)) ([e5e3825](https://github.com/perminder-klair/subwave/commit/e5e38256b8c26b266d17e36bd33bd48e8a792e90))


### Performance

* **liquidsoap:** build the transition gestures and the ducks on tracks (2.4.6, bit-identical) ([#2463](https://github.com/perminder-klair/subwave/issues/2463)) ([cb439a6](https://github.com/perminder-klair/subwave/commit/cb439a6582dd5491b058ff03b2246f35836a2d1a))


### Documentation

* dispatch and site copy for the 1.7 iOS app (Siri, CarPlay, iPad) ([#2446](https://github.com/perminder-klair/subwave/issues/2446)) ([dece9f4](https://github.com/perminder-klair/subwave/commit/dece9f43d594a363e0a3529ffc4fc4cdc663cc5a))
* document subwave tunnel ([#2461](https://github.com/perminder-klair/subwave/issues/2461)) ([8f0fd3c](https://github.com/perminder-klair/subwave/commit/8f0fd3c5c0950ee228bf79e0cf4f9946a45ec5a7))
* let light commands run beside heavy ones ([#2521](https://github.com/perminder-klair/subwave/issues/2521)) ([8b19b54](https://github.com/perminder-klair/subwave/commit/8b19b54dde40fb05e88718b79f15ec90b8f0c032))
* **news:** SUB/WAVE app 1.8 brings an Apple Watch app ([#2544](https://github.com/perminder-klair/subwave/issues/2544)) ([3bfe754](https://github.com/perminder-klair/subwave/commit/3bfe754ed83cc04fcf2ed10be3a9a8a21f55c1b1))

## [1.35.0](https://github.com/perminder-klair/subwave/compare/v1.34.0...v1.35.0) (2026-11-30)


### Features

* **cli:** subwave source add / list / remove for music-source plugins ([#2419](https://github.com/perminder-klair/subwave/issues/2419)) ([8277ee7](https://github.com/perminder-klair/subwave/commit/8277ee70d80d5af9909a0c544bb9bdf92a1223dd))
* **doctor:** allow dismissing warnings and detect Ollama GPU VRAM ([#2430](https://github.com/perminder-klair/subwave/issues/2430)) ([e79246b](https://github.com/perminder-klair/subwave/commit/e79246bc222df5289d57233a2a8f3d73eb683f5b))
* **library:** Blocked tab shows the tracks each entry blocks, a colour per entry kind ([05aad6d](https://github.com/perminder-klair/subwave/commit/05aad6de3926bf7cadeff0a3e3bf3d597ac84917))
* **library:** Blocked tab shows the tracks each entry blocks, a colour per entry kind ([94b80cd](https://github.com/perminder-klair/subwave/commit/94b80cd5a32e5a405b3d01d218d1b23c4c50433d))
* **library:** clear all likes and show the file path in the track editor ([#2411](https://github.com/perminder-klair/subwave/issues/2411)) ([dacd586](https://github.com/perminder-klair/subwave/commit/dacd586aa44169f67c2fd9156bbc2cf4232725f5))
* **library:** play a track from the admin, with a progress bar to seek ([#2381](https://github.com/perminder-klair/subwave/issues/2381)) ([1ddb0dd](https://github.com/perminder-klair/subwave/commit/1ddb0ddea3a539fed5ea18ea213f21043cc3dfd1))
* music sources beyond Navidrome through the SUB/WAVE music router ([#692](https://github.com/perminder-klair/subwave/issues/692)) ([#1827](https://github.com/perminder-klair/subwave/issues/1827)) ([3be0363](https://github.com/perminder-klair/subwave/commit/3be0363b338a172fb4e3967e4b713bcbcca00ffb))
* **music-source:** one Music source page — source picker, guided switch, router diagnostics ([#1839](https://github.com/perminder-klair/subwave/issues/1839)) ([ee877cb](https://github.com/perminder-klair/subwave/commit/ee877cb82b6fc129f40ce2dd70879db9b57e834d))
* **player:** a skip cheat code for the station's admin ([#2392](https://github.com/perminder-klair/subwave/issues/2392)) ([5fc1f67](https://github.com/perminder-klair/subwave/commit/5fc1f67e74de50efa2c364c269809f398b3f00d9))
* **router:** publish the plugin contract and conformance kit as @subwave/source-sdk ([#2417](https://github.com/perminder-klair/subwave/issues/2417)) ([08213c1](https://github.com/perminder-klair/subwave/commit/08213c158a3f5d3a5f39b83d9ea83b1b62f92138)), closes [#2415](https://github.com/perminder-klair/subwave/issues/2415)
* **web:** a /plugins directory for community music-source plugins ([#2418](https://github.com/perminder-klair/subwave/issues/2418)) ([8bd0961](https://github.com/perminder-klair/subwave/commit/8bd09611a87d2ec623081add610c08a9eb34a06b))
* **web:** unfocus mode for the Drift skin ([#2431](https://github.com/perminder-klair/subwave/issues/2431)) ([d03728c](https://github.com/perminder-klair/subwave/commit/d03728c5e6f381e7665d371f336ba7a78cc383c6))


### Bug Fixes

* **caddy:** rewrite Icecast Location over HTTPS and strip stream Cookie ([#2429](https://github.com/perminder-klair/subwave/issues/2429)) ([d6ec9db](https://github.com/perminder-klair/subwave/commit/d6ec9db7d0f463dc46622aa1f0dc55aed03c8be2)), closes [#2405](https://github.com/perminder-klair/subwave/issues/2405)
* **controller:** exclude idle-pause time from on-air elapsed clock ([#2427](https://github.com/perminder-klair/subwave/issues/2427)) ([6837ec6](https://github.com/perminder-klair/subwave/commit/6837ec6dc4b2cd0482fbbd19e52793f8793de35e))
* **music-source:** make routing Navidrome through the router a safe, findable step ([#2421](https://github.com/perminder-klair/subwave/issues/2421)) ([14c640f](https://github.com/perminder-klair/subwave/commit/14c640f457143d816e5d7af4c2256a0ec628b7fc))
* **music-source:** serve only rows a walk after the switch saw ([#2424](https://github.com/perminder-klair/subwave/issues/2424)) ([14c2962](https://github.com/perminder-klair/subwave/commit/14c296279ff1f9cef80b054e7c99d05e20a73caf)), closes [#2423](https://github.com/perminder-klair/subwave/issues/2423)
* **picker:** keep genre-run guard active under strict playlist lock ([#2428](https://github.com/perminder-klair/subwave/issues/2428)) ([2e5e67a](https://github.com/perminder-klair/subwave/commit/2e5e67a8662f25f3a5bbf0475d45f5ceec759ca1))
* **picker:** write pick notes in the on-air persona's language ([#2425](https://github.com/perminder-klair/subwave/issues/2425)) ([04482b0](https://github.com/perminder-klair/subwave/commit/04482b0c88639f7e6209e9f096fc693f0c089fdd))


### Documentation

* multiple sources video on news + manual, new README showreel ([#2422](https://github.com/perminder-klair/subwave/issues/2422)) ([8f6d51b](https://github.com/perminder-klair/subwave/commit/8f6d51b8c7e8451a31d96b06fb356846b724e302))

## [1.34.0](https://github.com/perminder-klair/subwave/compare/v1.33.0...v1.34.0) (2026-11-22)


### Features

* add verbatim station IDs per persona ([#1870](https://github.com/perminder-klair/subwave/issues/1870)) ([200495e](https://github.com/perminder-klair/subwave/commit/200495e4f7b17a7eb267171453f4f26cf0415dee))
* **admin:** a compact Steer card with an end-time readout and shorter copy ([#2396](https://github.com/perminder-klair/subwave/issues/2396)) ([4471def](https://github.com/perminder-klair/subwave/commit/4471defc82ae3d44027ad104bd1be67a31870cf1))
* **community:** redesign the /apps page to match the community catalog pages ([#2395](https://github.com/perminder-klair/subwave/issues/2395)) ([4fc93c9](https://github.com/perminder-klair/subwave/commit/4fc93c93058b51e1cfbea9e3e608a4f04924f56a))
* **community:** redesign the public catalog pages and add a /community hub ([#2386](https://github.com/perminder-klair/subwave/issues/2386)) ([123b2d9](https://github.com/perminder-klair/subwave/commit/123b2d9e96c5195341460d0637fee2a47c62242a))
* **doctor:** warn when a show lists only beds too short for its links ([#2371](https://github.com/perminder-klair/subwave/issues/2371)) ([277e9ae](https://github.com/perminder-klair/subwave/commit/277e9ae464fd88877471a945eaad5356f1fc8e02)), closes [#2367](https://github.com/perminder-klair/subwave/issues/2367)
* **doctor:** warn when the mixer is older than the jingle playlist swap ([#2374](https://github.com/perminder-klair/subwave/issues/2374)) ([6922cd4](https://github.com/perminder-klair/subwave/commit/6922cd46a31f6b0af3d46e6a18ed073077d45e44)), closes [#2367](https://github.com/perminder-klair/subwave/issues/2367)
* **festivals:** optional from/to dates for a festival ([#2369](https://github.com/perminder-klair/subwave/issues/2369)) ([5ca2869](https://github.com/perminder-klair/subwave/commit/5ca28690be6cbd594f61583f5812fc2050915f92)), closes [#2112](https://github.com/perminder-klair/subwave/issues/2112)
* **jingles:** show jingle lists apply under the mixer-counted rotate ([#2373](https://github.com/perminder-klair/subwave/issues/2373)) ([9fac475](https://github.com/perminder-klair/subwave/commit/9fac4757670ea9909ef8e4231a438b56d3a4ab46))
* **landing:** a Cloud page, the side pages, and a dispatch announcing the Cloud Edition ([#2388](https://github.com/perminder-klair/subwave/issues/2388)) ([b5c6fe1](https://github.com/perminder-klair/subwave/commit/b5c6fe1e8ac3384e8e282f64823a028f4bcea594))
* **landing:** list Porch Mail as a sponsor on the project site ([#2380](https://github.com/perminder-klair/subwave/issues/2380)) ([3a45800](https://github.com/perminder-klair/subwave/commit/3a4580000cbc1bac8b5649d9dd8bf6ae454f1937))
* **library:** one line of counts on the Library page, and what needs the operator ([#2322](https://github.com/perminder-klair/subwave/issues/2322)) ([1838cf9](https://github.com/perminder-klair/subwave/commit/1838cf99b1717085e2b465922388259c8007caf0))
* **personas:** let a persona mix languages on air (alsoSpeaks) ([#1740](https://github.com/perminder-klair/subwave/issues/1740)) ([08af283](https://github.com/perminder-klair/subwave/commit/08af2838147a7804f54d8a1574923775da3c63ab))
* **player:** let listeners read times in their local zone ([#2382](https://github.com/perminder-klair/subwave/issues/2382)) ([c3b510d](https://github.com/perminder-klair/subwave/commit/c3b510de73adbc378b880b1908f5ee8045289e88))
* **player:** the classic skin's cover enlarges when pressed ([#2345](https://github.com/perminder-klair/subwave/issues/2345)) ([920dde8](https://github.com/perminder-klair/subwave/commit/920dde88ab67512feaacc0a382576b06c8f1166d))
* **player:** the schedule drawer reads in the listener's chosen clock ([#2394](https://github.com/perminder-klair/subwave/issues/2394)) ([4faad94](https://github.com/perminder-klair/subwave/commit/4faad94bd99d3f2c9289f95d75314e03319d6bf7))
* **settings:** make DJ Brain a source on LLM provider, not a tab of its own ([#2397](https://github.com/perminder-klair/subwave/issues/2397)) ([b702ee2](https://github.com/perminder-klair/subwave/commit/b702ee205ca856b7b859251607705deddff4378d))
* **setup:** one DJ Brain key wires the brain, and the voice on Brain Studio ([#2390](https://github.com/perminder-klair/subwave/issues/2390)) ([be886ee](https://github.com/perminder-klair/subwave/commit/be886ee8201620b6eaff6fa225b403a0063f3d06))
* **shows:** a listener-facing description, separate from the DJ brief ([#2370](https://github.com/perminder-klair/subwave/issues/2370)) ([7eed450](https://github.com/perminder-klair/subwave/commit/7eed450b8b5677bd42823bf04f80f42a9559e20b)), closes [#2358](https://github.com/perminder-klair/subwave/issues/2358)
* **shows:** choose jingles and beds per show ([#2297](https://github.com/perminder-klair/subwave/issues/2297)) ([6dd0d5c](https://github.com/perminder-klair/subwave/commit/6dd0d5c871c842d9e3c2564d7210d6e2df8c274f))


### Bug Fixes

* **dash:** Requests rows show the date, the time taken in words, and the route once ([#2378](https://github.com/perminder-klair/subwave/issues/2378)) ([6301a7f](https://github.com/perminder-klair/subwave/commit/6301a7fa82d7e8765c6663738f54e92cdac4cc9d))
* **deps:** clear npm audit in web and controller ([#2387](https://github.com/perminder-klair/subwave/issues/2387)) ([#2391](https://github.com/perminder-klair/subwave/issues/2391)) ([23ab42f](https://github.com/perminder-klair/subwave/commit/23ab42f2c6614e574a254369a730c55e89738f98))
* **idents:** a verbatim station ID no longer waits on the context fetch ([#2368](https://github.com/perminder-klair/subwave/issues/2368)) ([2d924d9](https://github.com/perminder-klair/subwave/commit/2d924d906fd737254cf42e11fa8c84dfe0374f2a))
* **liquidsoap:** stop jingle seams leaking clocks that grow CPU with uptime ([#2372](https://github.com/perminder-klair/subwave/issues/2372)) ([9e7c2cc](https://github.com/perminder-klair/subwave/commit/9e7c2cccd8daf8f5e7a21b80cdf74baeed31fc7c))
* **picker:** yield while building strict show pools ([#2377](https://github.com/perminder-klair/subwave/issues/2377)) ([8d0ce73](https://github.com/perminder-klair/subwave/commit/8d0ce73e9c1126486d95e27a20f215b4f9d0968d))
* **web:** move voice levelling into Settings → Voice Advanced ([#2398](https://github.com/perminder-klair/subwave/issues/2398)) ([b0b4826](https://github.com/perminder-klair/subwave/commit/b0b4826f70c3dc35cc75dbd896bf26b4c37cccbb))


### Documentation

* a dispatch on the shop, and DJ Brain's current price and Hosted's domain ([#2389](https://github.com/perminder-klair/subwave/issues/2389)) ([5324465](https://github.com/perminder-klair/subwave/commit/5324465c47d6d22d303a7beb4d0486d7f2eaa0ec))
* **news:** add Steal the radio dispatch for gta.getsubwave.com ([#2379](https://github.com/perminder-klair/subwave/issues/2379)) ([c1f28d0](https://github.com/perminder-klair/subwave/commit/c1f28d0924e969dc9c84cf29515853f317586914))

## [1.33.0](https://github.com/perminder-klair/subwave/compare/v1.32.0...v1.33.0) (2026-11-18)


### Features

* add Cheaper Inference as an OpenAI-compatible LLM provider ([#2097](https://github.com/perminder-klair/subwave/issues/2097)) ([3d2c92a](https://github.com/perminder-klair/subwave/commit/3d2c92a71802e15aea5e99afd2b17de18511ad5a))
* **llm:** reasoning levels per leg ([#2356](https://github.com/perminder-klair/subwave/issues/2356)) ([76c344a](https://github.com/perminder-klair/subwave/commit/76c344ac067727f4c8d41e51b8cfe706c7ae5c7c)), closes [#2296](https://github.com/perminder-klair/subwave/issues/2296)
* **llm:** request parameters and tool-call overrides for OpenAI-compatible legs ([#2355](https://github.com/perminder-klair/subwave/issues/2355)) ([ee27d73](https://github.com/perminder-klair/subwave/commit/ee27d73e712da6115e6eb8a65e278b02d5295e15)), closes [#2296](https://github.com/perminder-klair/subwave/issues/2296)
* **search:** add Parallel as a keyless web-search provider ([#2278](https://github.com/perminder-klair/subwave/issues/2278)) ([f449e8a](https://github.com/perminder-klair/subwave/commit/f449e8abaa932fcdcef17bb9b1f0c270c8787b7c))
* **search:** SpecStream as a web-search backend ([#2346](https://github.com/perminder-klair/subwave/issues/2346)) ([8fd4285](https://github.com/perminder-klair/subwave/commit/8fd428525e5433a5eaebdad661795d058996fa8c))
* **tagging:** energy from the audio for LLM-tagged tracks: fill an empty one, overrule a clearly wrong one (both opt-in) ([#2315](https://github.com/perminder-klair/subwave/issues/2315)) ([207f92d](https://github.com/perminder-klair/subwave/commit/207f92d3205ef2523480168bcbc4cda4ae0d7fc6))
* **transitions:** cut a fade ending at its audible end, read off a loudness curve ([#2332](https://github.com/perminder-klair/subwave/issues/2332)) ([3c54c38](https://github.com/perminder-klair/subwave/commit/3c54c3850a2e69aa8a8b682095f75f3ff0866d86))


### Bug Fixes

* **analysis:** Sound: line vector follow-ups from [#2240](https://github.com/perminder-klair/subwave/issues/2240) ([#2354](https://github.com/perminder-klair/subwave/issues/2354)) ([857e622](https://github.com/perminder-klair/subwave/commit/857e6223181d1a50b293028bc692d10054d1df6a)), closes [#2313](https://github.com/perminder-klair/subwave/issues/2313)
* **analyzer:** a tail whose curve meter failed settles instead of re-reading every pass ([#2360](https://github.com/perminder-klair/subwave/issues/2360)) ([5e56a6f](https://github.com/perminder-klair/subwave/commit/5e56a6f5c408aea9752eb3915f0aab69126c93cb))
* **analyzer:** drop diffq; a quantised DEMUCS_MODEL loads htdemucs ([#2243](https://github.com/perminder-klair/subwave/issues/2243)) ([62e7fdd](https://github.com/perminder-klair/subwave/commit/62e7fdd9ed81a8e1e66071d07cbc8bbf1d1938f5)), closes [#2198](https://github.com/perminder-klair/subwave/issues/2198)
* **analyzer:** fall back to cpu when the GPU can't run a kernel, and publish a cu124 analyzer build ([#2311](https://github.com/perminder-klair/subwave/issues/2311)) ([77ce5e0](https://github.com/perminder-klair/subwave/commit/77ce5e076a38c4a5c1afce6a22b27e19ac61a027)), closes [#2280](https://github.com/perminder-klair/subwave/issues/2280)
* **cli:** stop compiled binaries loading the working directory's .env ([#2207](https://github.com/perminder-klair/subwave/issues/2207)) ([07ba00b](https://github.com/perminder-klair/subwave/commit/07ba00bb10b11ef0cc83a3f27a1dd66a5db869ea))
* **compose:** run the controller and web under tini (init: true) ([#2344](https://github.com/perminder-klair/subwave/issues/2344)) ([50efadd](https://github.com/perminder-klair/subwave/commit/50efadd6f44b2df6bd3c5f9925d82c2615450ecc))
* **liquidsoap:** drop a coast request resolved from a replaced auto.m3u, and warn on an off-coast play ([#2364](https://github.com/perminder-klair/subwave/issues/2364)) ([2cd1c11](https://github.com/perminder-klair/subwave/commit/2cd1c1149cbbe3ec17a2d20f07830675c618529b)), closes [#2213](https://github.com/perminder-klair/subwave/issues/2213)
* **llm:** Default reasoning on manual-thinking Claude thinks on a fixed 1,024-token budget ([#2363](https://github.com/perminder-klair/subwave/issues/2363)) ([d3bc501](https://github.com/perminder-klair/subwave/commit/d3bc50108eba891541ee51fe57f172312bf55b51)), closes [#2357](https://github.com/perminder-klair/subwave/issues/2357)
* **stations:** creating a second station no longer takes the AIO off the air ([#2350](https://github.com/perminder-klair/subwave/issues/2350)) ([dc68bac](https://github.com/perminder-klair/subwave/commit/dc68bac14c3d85539c65e76eb4bc932ec89dff21))
* **stems:** a usage journal keeps the stored cache size true across a walk ([#2351](https://github.com/perminder-klair/subwave/issues/2351)) ([9d7b9ab](https://github.com/perminder-klair/subwave/commit/9d7b9ab581d67170a33f6eb0268c75473430d32a)), closes [#2317](https://github.com/perminder-klair/subwave/issues/2317)
* **stems:** a writer that dies mid-change stops the stored cache size being trusted ([#2362](https://github.com/perminder-klair/subwave/issues/2362)) ([c9c4523](https://github.com/perminder-klair/subwave/commit/c9c4523a1d18dd9f119e62a0efec682a3eebdfb2)), closes [#2352](https://github.com/perminder-klair/subwave/issues/2352)
* **transitions:** the stem blend reads the outgoing tail through the projection ([#2359](https://github.com/perminder-klair/subwave/issues/2359)) ([e0676be](https://github.com/perminder-klair/subwave/commit/e0676beb9408a4097334c606a8f479ccbba09ba2))
* **tts:** rescue each persona in its own voice when its engine fails ([#2089](https://github.com/perminder-klair/subwave/issues/2089)) ([9ad51b2](https://github.com/perminder-klair/subwave/commit/9ad51b2305602beecf181c4fd497b273f6b60996))
* **ui:** make Last.fm tags work without scrobbling obvious ([#2316](https://github.com/perminder-klair/subwave/issues/2316)) ([c382ac8](https://github.com/perminder-klair/subwave/commit/c382ac8547fd6f48b1a2709594d67c86c1efc254))


### Refactors

* **library:** name the audio-energy pass for what it does ([#2361](https://github.com/perminder-klair/subwave/issues/2361)) ([06a49c4](https://github.com/perminder-klair/subwave/commit/06a49c43c67ef441db3e629bf82eeec693122cee))

## [1.32.0](https://github.com/perminder-klair/subwave/compare/v1.31.0...v1.32.0) (2026-11-13)


### Features

* **analysis:** place the tail window where the music stops (tail v2) ([#2284](https://github.com/perminder-klair/subwave/issues/2284)) ([14ebf49](https://github.com/perminder-klair/subwave/commit/14ebf494f99b0aa0c1bac5ecc39ec081e37c531b))
* **library:** era review: why an album's year is distrusted, a decision per album, and an export ([#2274](https://github.com/perminder-klair/subwave/issues/2274)) ([089509e](https://github.com/perminder-klair/subwave/commit/089509e21ef1df2dabeb8ad0eccaf9943b211ce0))
* **library:** the original year is a facet, with found / not found / error kept apart, and Discogs as its fallback ([#2288](https://github.com/perminder-klair/subwave/issues/2288)) ([47dcbeb](https://github.com/perminder-klair/subwave/commit/47dcbebc17976829a37743b0ab21b9ab37938a7a))
* **platter:** turn the song's lyrics as a wheel in focus mode, and hold the record's sheen still ([#2303](https://github.com/perminder-klair/subwave/issues/2303)) ([eb39db5](https://github.com/perminder-klair/subwave/commit/eb39db522253e5d49d1c69798a1cfef183ae6b97))
* **stats:** show each country's flag in Who's listening's Top countries ([#2309](https://github.com/perminder-klair/subwave/issues/2309)) ([8afd325](https://github.com/perminder-klair/subwave/commit/8afd325b97aa1cb0726d673a165b803b23485afd))
* **talk:** hold the music duck between presenters (opt-in) ([#2300](https://github.com/perminder-klair/subwave/issues/2300)) ([558ece2](https://github.com/perminder-klair/subwave/commit/558ece2129b01414bc6fd91fd976d847a838f847))


### Bug Fixes

* **admin:** stop presenting hosted ceilings as plan limits ([#2277](https://github.com/perminder-klair/subwave/issues/2277)) ([e8cf2ad](https://github.com/perminder-klair/subwave/commit/e8cf2ad1b432d10ecf1ee0f581d16ee234b744b6))
* **analysis:** a vocal-only plan also places a due tail, so one separation settles both ([#2329](https://github.com/perminder-klair/subwave/issues/2329)) ([4389f95](https://github.com/perminder-klair/subwave/commit/4389f954982109b2268b44931310b517aed16084))
* **analysis:** keep stored tail vocals when a vocal-on pass's tail separation fails ([#2324](https://github.com/perminder-klair/subwave/issues/2324)) ([89833ed](https://github.com/perminder-klair/subwave/commit/89833ed094f0f478b575b909b93dbd45ad88323c))
* **analyzer:** resend a request that dies on a stale keep-alive socket ([#2271](https://github.com/perminder-klair/subwave/issues/2271)) ([d54e632](https://github.com/perminder-klair/subwave/commit/d54e6324f8dcf003de600877b636b248a2b0b5e8))
* **analyzer:** stop the opening vocal check reading bleed as singing ([#2312](https://github.com/perminder-klair/subwave/issues/2312)) ([a1924d9](https://github.com/perminder-klair/subwave/commit/a1924d97bb08dde2ed5958d670b153307a80e653)), closes [#2237](https://github.com/perminder-klair/subwave/issues/2237)
* **episodes:** one set of an artist's tracks, whichever path builds the catalogue ([#2337](https://github.com/perminder-klair/subwave/issues/2337)) ([5a8b386](https://github.com/perminder-klair/subwave/commit/5a8b3863457ac85816d0d0ffcc8a2550c0afca4c)), closes [#2333](https://github.com/perminder-klair/subwave/issues/2333)
* **episodes:** the albums fallback keeps an artist's first credits on other records ([#2334](https://github.com/perminder-klair/subwave/issues/2334)) ([7eb0bef](https://github.com/perminder-klair/subwave/commit/7eb0bef4e81e2e7f4bcf485ba9f295c4431e1c67)), closes [#2333](https://github.com/perminder-klair/subwave/issues/2333)
* **handoff:** don't reopen the ending show on a show-to-autonomous mic-pass ([#2307](https://github.com/perminder-klair/subwave/issues/2307)) ([e2a77ec](https://github.com/perminder-klair/subwave/commit/e2a77ec89b21ee398fd5838c4aa5a103502c65e7))
* **library:** a blocked track and a heart follow their file; the never-play list is backed up ([#2272](https://github.com/perminder-klair/subwave/issues/2272)) ([0125249](https://github.com/perminder-klair/subwave/commit/012524903fb1463c291958ecaacba6cd8af24fae))
* **library:** a track that leaves a one-year album gets its own year back ([#2327](https://github.com/perminder-klair/subwave/issues/2327)) ([916ac3c](https://github.com/perminder-klair/subwave/commit/916ac3c8851091ad7b1d5ceea1efdcdc0cf2ff89)), closes [#2319](https://github.com/perminder-klair/subwave/issues/2319)
* **library:** keep Last.fm tags through a Retag that fetches nothing ([#2298](https://github.com/perminder-klair/subwave/issues/2298)) ([0d72340](https://github.com/perminder-klair/subwave/commit/0d723403506a535232e053132e88948a3aa0c7f1))
* **observatory:** fit the sound map on a sample so large libraries stop running out of heap ([#2331](https://github.com/perminder-klair/subwave/issues/2331)) ([103386b](https://github.com/perminder-klair/subwave/commit/103386b210866bdaafc88be0bea9c36a9420a8b5))
* **observatory:** hold the sound-map boot retry only after running out of memory ([#2335](https://github.com/perminder-klair/subwave/issues/2335)) ([dd124b0](https://github.com/perminder-klair/subwave/commit/dd124b0bffc074abf030ce975046ca01eef827bd))
* **picker:** relax track recency for the discovery list, not per source ([#2326](https://github.com/perminder-klair/subwave/issues/2326)) ([b54b910](https://github.com/perminder-klair/subwave/commit/b54b9107c0a3bb754984d8bd58b000f1c8f27917))
* **programme:** one rule for a no-subject plan's angle across every beat ([#2336](https://github.com/perminder-klair/subwave/issues/2336)) ([8c2b57c](https://github.com/perminder-klair/subwave/commit/8c2b57c176e28d5d7334516781031be0de98f8bf))
* **programme:** wait for the episode preparation before planning or greeting with its angle ([#2330](https://github.com/perminder-klair/subwave/issues/2330)) ([2f74fc5](https://github.com/perminder-klair/subwave/commit/2f74fc5e3a54a51c05da4b1ea7bb3c65852d57ea)), closes [#2321](https://github.com/perminder-klair/subwave/issues/2321)
* **recency:** an artist episode never repeats a track within an airing, and honours full rotation ([#2325](https://github.com/perminder-klair/subwave/issues/2325)) ([b87e47c](https://github.com/perminder-klair/subwave/commit/b87e47c1e894a0a4691607d004b57ec1b321185c))
* **skills:** honour talk-only-between-tracks for cron skills ([#2299](https://github.com/perminder-klair/subwave/issues/2299)) ([fff29ab](https://github.com/perminder-klair/subwave/commit/fff29ab36673320d6c8fe1f6322324b4f3dd1dd6))
* **stems:** a dropped or moved stem dir comes off the stored cache size ([#2273](https://github.com/perminder-klair/subwave/issues/2273)) ([7ae57b3](https://github.com/perminder-klair/subwave/commit/7ae57b3492ad60b62481782f772fc6ef9cedc3ad))
* **stems:** stamp each stem window with its recording so a rewrite never mixes two ([#2328](https://github.com/perminder-klair/subwave/issues/2328)) ([2518733](https://github.com/perminder-klair/subwave/commit/251873382f0f3e5679e93d1afd18397b18413539))


### Documentation

* **homeassistant:** request a song from Assist or a dashboard ([#2306](https://github.com/perminder-klair/subwave/issues/2306)) ([16ab4e6](https://github.com/perminder-klair/subwave/commit/16ab4e638614087d0d860d8dbb2088b74a7b2462))

## [1.31.0](https://github.com/perminder-klair/subwave/compare/v1.30.0...v1.31.0) (2026-11-09)


### Features

* **analysis:** whole-file loudness v2, edges and a loudness curve from one decode, measured as it airs ([#2041](https://github.com/perminder-klair/subwave/issues/2041)) ([acb0db0](https://github.com/perminder-klair/subwave/commit/acb0db0afdf01319ee711366f560fb46814f15bf))
* **docker:** publish a cu124 AIO CUDA image ([#2265](https://github.com/perminder-klair/subwave/issues/2265)) ([740936c](https://github.com/perminder-klair/subwave/commit/740936c248f24accb6e78a3aaa6595e479e228bd))
* hosted mode for SUB/WAVE Cloud stations, shared Kokoro, and a small-library coast fallback ([#2260](https://github.com/perminder-klair/subwave/issues/2260)) ([6fda31e](https://github.com/perminder-klair/subwave/commit/6fda31ee7cbcca8c5e5b370b9f779c1f784db7a0))
* **library:** tag new tracks automatically on a daily schedule ([#2292](https://github.com/perminder-klair/subwave/issues/2292)) ([5b936f3](https://github.com/perminder-klair/subwave/commit/5b936f345b627af3df2b64a76ecbba1964e99cc4))
* **search:** Outcrawl as a web-search backend ([#2239](https://github.com/perminder-klair/subwave/issues/2239)) ([8805abf](https://github.com/perminder-klair/subwave/commit/8805abfe0998eb5905e8c74ca5692ce4b4c34474))
* **skills:** per-skill TTS voice override ([#1778](https://github.com/perminder-klair/subwave/issues/1778)) ([db3dc96](https://github.com/perminder-klair/subwave/commit/db3dc96242ab0263fa8db50f00c045f4959bcba1))
* **steer:** steer the music and the talk from the dashboard for a while ([#1924](https://github.com/perminder-klair/subwave/issues/1924)) ([eb366a4](https://github.com/perminder-klair/subwave/commit/eb366a460768a4940132a3c744f4b272c62bd057))
* **tagger:** give the tagging LLM the measured track, and stamp blind tags ([#2286](https://github.com/perminder-klair/subwave/issues/2286)) ([9cda77f](https://github.com/perminder-klair/subwave/commit/9cda77f63d9b012a5cf06b6fdfcc516aee7c38e3))
* **tts:** add tts-bench, a harness that measures each engine's renders ([#2111](https://github.com/perminder-klair/subwave/issues/2111)) ([9a6ecb5](https://github.com/perminder-klair/subwave/commit/9a6ecb5c4663bac1d6aa5d0726d1e7f4e8ad3d1a))


### Bug Fixes

* **admin:** align the speech-correction fields on one line ([#2267](https://github.com/perminder-klair/subwave/issues/2267)) ([d77875a](https://github.com/perminder-klair/subwave/commit/d77875a702a437949a57e729f3904649a188dbcf))
* **analysis:** keep tail vocal evidence through a vocal-off re-analyze ([#2290](https://github.com/perminder-klair/subwave/issues/2290)) ([673d272](https://github.com/perminder-klair/subwave/commit/673d272cdb6112f365c2583f7d7994c883461661)), closes [#2255](https://github.com/perminder-klair/subwave/issues/2255)
* **analyzer:** report the pool size on /health, and separate only the missing tail ([#2289](https://github.com/perminder-klair/subwave/issues/2289)) ([c7b3959](https://github.com/perminder-klair/subwave/commit/c7b39597fe72c5f5d02110437c310519d3268147)), closes [#2253](https://github.com/perminder-klair/subwave/issues/2253)
* **analyzer:** ship librosa's numba kernels pre-compiled in the image ([#2219](https://github.com/perminder-klair/subwave/issues/2219)) ([ad4a278](https://github.com/perminder-klair/subwave/commit/ad4a278bdb1add78a93b535f2ac49518dcb7c87b))
* **cli:** exit non-zero when subwave update fails ([#2206](https://github.com/perminder-klair/subwave/issues/2206)) ([f241ff1](https://github.com/perminder-klair/subwave/commit/f241ff1ce8ddfa14ecc1f9eaae6b167d2805f5e9)), closes [#2205](https://github.com/perminder-klair/subwave/issues/2205)
* **cli:** keep Linux prompts on stdin, not a /dev/tty stream Bun can't read ([#2262](https://github.com/perminder-klair/subwave/issues/2262)) ([#2263](https://github.com/perminder-klair/subwave/issues/2263)) ([a9d1f07](https://github.com/perminder-klair/subwave/commit/a9d1f0781d591a4bd84b9b9fc7eca22e1d7ea594))
* **cli:** say init keeps the existing .env instead of claiming to overwrite it ([#2204](https://github.com/perminder-klair/subwave/issues/2204)) ([#2208](https://github.com/perminder-klair/subwave/issues/2208)) ([5ed918f](https://github.com/perminder-klair/subwave/commit/5ed918fab7f0493cc86fbf47602671798d6c5866))
* **scheduler:** roll the session when the station hour or show moves, not on minute 0 ([#2291](https://github.com/perminder-klair/subwave/issues/2291)) ([154c9b6](https://github.com/perminder-klair/subwave/commit/154c9b6c9b563e1119de695b4fb608b7cef242da)), closes [#2254](https://github.com/perminder-klair/subwave/issues/2254)
* **stems:** undeletable stem dirs no longer stop pick-time stems for good ([#2287](https://github.com/perminder-klair/subwave/issues/2287)) ([5821341](https://github.com/perminder-klair/subwave/commit/582134170432857d77b2ef7978a75a5912f4d037)), closes [#2253](https://github.com/perminder-klair/subwave/issues/2253)
* **tagger:** stop counting untaggable tracks as tagged and re-asking the LLM every run ([#2285](https://github.com/perminder-klair/subwave/issues/2285)) ([1598464](https://github.com/perminder-klair/subwave/commit/15984645847ab455a24fb28458e0544d218e7394))
* **talk:** open the hourly check, idents, banter and segments on the station clock ([#2293](https://github.com/perminder-klair/subwave/issues/2293)) ([1a962d8](https://github.com/perminder-klair/subwave/commit/1a962d86bed4d7fda150c1acac78d2f6c37c3300))
* **unraid:** break the CA overview into paragraphs, document the blank-icon outage ([#2261](https://github.com/perminder-klair/subwave/issues/2261)) ([de6d324](https://github.com/perminder-klair/subwave/commit/de6d3247dd61adf2e73c1edbd6f73b5747abf640))
* **weather:** say what the forecast says, and give the weather skill the next hours ([#2211](https://github.com/perminder-klair/subwave/issues/2211)) ([ecfd5df](https://github.com/perminder-klair/subwave/commit/ecfd5df6d4b89c471b180e66cd2f42ff9985f62f))


### Documentation

* use hello@getsubwave.com as the public contact address ([#2264](https://github.com/perminder-klair/subwave/issues/2264)) ([5dbe2ca](https://github.com/perminder-klair/subwave/commit/5dbe2ca2a717ab86872041327ef686f5baff39e9))

## [1.30.0](https://github.com/perminder-klair/subwave/compare/v1.29.0...v1.30.0) (2026-11-03)


### Features

* **doctor:** warn when the mixer can't read the library mount ([7050ac4](https://github.com/perminder-klair/subwave/commit/7050ac46f78838b0c31eb7ad6c4a4afe77fa0228))
* **library:** accept replaced files without clearing their analysis ([9f4b3c0](https://github.com/perminder-klair/subwave/commit/9f4b3c09e69495b2cda2573a98fe4cfe125f1e6a))
* **library:** explicit flag and clean shows ([#2215](https://github.com/perminder-klair/subwave/issues/2215)) ([48845fe](https://github.com/perminder-klair/subwave/commit/48845fedfba84d9a9b44840a6fc88d215b7d36fb))
* **library:** forward the replaced-file answers from the API ([ddf19c9](https://github.com/perminder-klair/subwave/commit/ddf19c9ec57954752ed38606dafc27389fb36de1))
* **library:** keep each track's file path, format, size and bitrate from the walk ([666f6d9](https://github.com/perminder-klair/subwave/commit/666f6d9867f9903c28bf9b093c4713656562f02d))
* **library:** opt-in track-level Last.fm tags ([#2216](https://github.com/perminder-klair/subwave/issues/2216)) ([3a752cf](https://github.com/perminder-klair/subwave/commit/3a752cf370ed3f75e735c651d8cb232471ce5c4e))
* **library:** score CLAP sound descriptors and show them to the operator ([#2214](https://github.com/perminder-klair/subwave/issues/2214)) ([9b24b17](https://github.com/perminder-klair/subwave/commit/9b24b17f88c96b14d224e6b7b5ef6375a69a8d59))
* **music:** keep Navidrome's Report Real Path on for SUB/WAVE's players ([05dd74e](https://github.com/perminder-klair/subwave/commit/05dd74e5366ab95e0461c919bdcd809e9a8c9026))
* **search:** Firecrawl as a web-search backend ([#2128](https://github.com/perminder-klair/subwave/issues/2128)) ([4b9d015](https://github.com/perminder-klair/subwave/commit/4b9d015cd98eab443bb6debfdc69abbbdaf2d9b5))
* **skills:** feed item age cap, dates to the DJ, and further feeds per skill ([#2184](https://github.com/perminder-klair/subwave/issues/2184)) ([53dac49](https://github.com/perminder-klair/subwave/commit/53dac4991ae2f52c531cc6ab65c68645c3518438))
* **stems:** purge orphan stem dirs, on one Stems settings page ([#2178](https://github.com/perminder-klair/subwave/issues/2178)) ([5a9d539](https://github.com/perminder-klair/subwave/commit/5a9d539602a7adcfaa431c349cac5e309cdfd056))
* **stems:** separate a held pick's missing stems while it waits (opt-in) ([#2250](https://github.com/perminder-klair/subwave/issues/2250)) ([c246de5](https://github.com/perminder-klair/subwave/commit/c246de5b2ce1bdb605853fcd6dd48ae42336e000))


### Bug Fixes

* **analyzer:** keep the file facts from the analyzer's own walk ([7fcbd87](https://github.com/perminder-klair/subwave/commit/7fcbd87bb17b3e190d480bbbd03b0f96a68dcf9d))
* **analyzer:** write shared stems and transition clips 777/666 ([#2177](https://github.com/perminder-klair/subwave/issues/2177)) ([01efbd2](https://github.com/perminder-klair/subwave/commit/01efbd2da869d5d1c8af5d1d9a782d65ca4df90e))
* **app:** back off a stream that dies just after it starts playing ([#2209](https://github.com/perminder-klair/subwave/issues/2209)) ([971ab33](https://github.com/perminder-klair/subwave/commit/971ab33ad33415f6be1cae9e016049b2e7f4199f))
* **ci:** hold the CLI release until its images are on GHCR ([#2220](https://github.com/perminder-klair/subwave/issues/2220)) ([1f8ec72](https://github.com/perminder-klair/subwave/commit/1f8ec72a2f099263e6bf4945d559bf4a2d62f253))
* **cli:** hand compose the moved version pin on the first update ([#2199](https://github.com/perminder-klair/subwave/issues/2199)) ([7045c21](https://github.com/perminder-klair/subwave/commit/7045c211bb2511b51f983ea4ba0d1a8bfecd9eb7)), closes [#2196](https://github.com/perminder-klair/subwave/issues/2196)
* **cli:** ship the clack input patch in release builds ([#2227](https://github.com/perminder-klair/subwave/issues/2227)) ([de7f29a](https://github.com/perminder-klair/subwave/commit/de7f29a736d9abbcfe017b18c64f6380d43bcda3))
* **dj:** never air a stand-in line such as "placeholder" ([#2183](https://github.com/perminder-klair/subwave/issues/2183)) ([ba76ff9](https://github.com/perminder-klair/subwave/commit/ba76ff9829857797a162dbb82ef7256ebe3be772))
* **edge:** stop the stream's Basic challenge opening a sign-in dialog over the web player ([#2193](https://github.com/perminder-klair/subwave/issues/2193)) ([d41f752](https://github.com/perminder-klair/subwave/commit/d41f7520d6f10ac54fc058a465a0fc9264ede59f))
* **library:** add each migration's columns under the write lock ([#2251](https://github.com/perminder-klair/subwave/issues/2251)) ([001aee3](https://github.com/perminder-klair/subwave/commit/001aee3e40c8c8015a165caf9cf759e216276f69))
* **library:** add the file columns under the write lock ([4c444f8](https://github.com/perminder-klair/subwave/commit/4c444f8500cb440160aff240df1d734f85e2ad58))
* **library:** ask the mixer about each local pick's own file ([#2232](https://github.com/perminder-klair/subwave/issues/2232)) ([d3aad51](https://github.com/perminder-klair/subwave/commit/d3aad51ad194049ef6284e044f5ae60d0d61d25f))
* **library:** count tail vocals in the instrumental verdict ([#2218](https://github.com/perminder-klair/subwave/issues/2218)) ([2d81aff](https://github.com/perminder-klair/subwave/commit/2d81afffeb368e24764535e0bfb1a78b50cf9764))
* **library:** give Last.fm tags an Auto choice, and keep it through a save ([#2241](https://github.com/perminder-klair/subwave/issues/2241)) ([06f7d6b](https://github.com/perminder-klair/subwave/commit/06f7d6b4d7f9c11507e500c8ea944f20f08d2e2a)), closes [#2233](https://github.com/perminder-klair/subwave/issues/2233)
* **library:** give the file facts one cleaning rule ([4329bf9](https://github.com/perminder-klair/subwave/commit/4329bf9c4741768b003bc59e54302b214d48a11a))
* **library:** hold a mass replaced-file clear, and ignore future file dates ([4a0f276](https://github.com/perminder-klair/subwave/commit/4a0f2769403cf565c9517309a19b6b72b5ff006b))
* **library:** judge a replaced file against its oldest measurement ([f64c2f4](https://github.com/perminder-klair/subwave/commit/f64c2f44a0300f134c6859b9db3f939a7120b18c))
* **library:** keep a hold visible after the run ends ([01c259f](https://github.com/perminder-klair/subwave/commit/01c259fc75e79780829d7e60837a3f279a2ca5ed))
* **library:** make an accept stick for a file dated ahead ([e454010](https://github.com/perminder-klair/subwave/commit/e45401083e0471c0cd9d9e93319dea5ea4be7e15))
* **library:** re-analyse a file replaced at the same path ([fd30e16](https://github.com/perminder-klair/subwave/commit/fd30e16003ed160136638ffc6e3afef7db863527))
* **library:** re-embed a vector when a later measurement moves its Sound: words ([#2240](https://github.com/perminder-klair/subwave/issues/2240)) ([5cac768](https://github.com/perminder-klair/subwave/commit/5cac7681bdb80a33dd3540c35e006e125cb661c3)), closes [#2236](https://github.com/perminder-klair/subwave/issues/2236)
* **library:** read a walk that runs out of pages as partial, and reword the size-only log ([a02ed47](https://github.com/perminder-klair/subwave/commit/a02ed47815f0a71806a099f51e39ec29d5c8a7a4))
* **library:** say what actually stopped a replaced-file read ([9c11074](https://github.com/perminder-klair/subwave/commit/9c1107433a73e50d64fbe2b8e23ab4d35c5872ab))
* **library:** say when Reconcile leaves replaced files on hold ([ff394c1](https://github.com/perminder-klair/subwave/commit/ff394c179c596b975a7517653ab2ca001a48fcee))
* **liquidsoap:** the sweep no longer steps the level when it engages or mid-blend ([#2210](https://github.com/perminder-klair/subwave/issues/2210)) ([81d6883](https://github.com/perminder-klair/subwave/commit/81d688384d038facc4642ec95612e5ef387e96d4))
* **liquidsoap:** transition gains ignore the per-track liq_amplify ([#2179](https://github.com/perminder-klair/subwave/issues/2179)) ([996320a](https://github.com/perminder-klair/subwave/commit/996320aeec8f30e45e1487a2b4840eed625db989))
* **music:** accept more private suffixes for the Navidrome password ([8c205fe](https://github.com/perminder-klair/subwave/commit/8c205fe30df24ca6e69b044deb4972fadd4c5794))
* **music:** let the password reach any private host ([d2d2fa3](https://github.com/perminder-klair/subwave/commit/d2d2fa3c03ce7e32e9606d236ec8403ea0b8461b))
* **music:** play a mapped real path only when the file proves it is the track ([#2247](https://github.com/perminder-klair/subwave/issues/2247)) ([1c4a9ff](https://github.com/perminder-klair/subwave/commit/1c4a9ff229e2bf4f12e6d911ff6f9c036f2ab3c6))
* **music:** play a real Navidrome path off the library mount ([7d688fa](https://github.com/perminder-klair/subwave/commit/7d688fac73eb63cee4cfb17c31e9a0825d71aed0))
* **music:** play from disk only once the mixer proves it can read the mount ([ecd0472](https://github.com/perminder-klair/subwave/commit/ecd0472fd2ec50ab5d776c0967657bcdc0ba8ca7))
* **music:** send the Navidrome password only over https or to a local host ([fef659b](https://github.com/perminder-klair/subwave/commit/fef659bbf8f0aa3e78e91366e117921d856b0d6f))
* **music:** stop stripping a real path at three segments ([37457b7](https://github.com/perminder-klair/subwave/commit/37457b7d0a949ce97dd4db77b3d2df6d20afcd5c))
* **music:** warn in the Doctor when Navidrome refuses the login ([e60e66c](https://github.com/perminder-klair/subwave/commit/e60e66c6bc427b17c67297e9dc6606dc3d699bdd))
* **requests:** look a named track up from the listener's words ([#2200](https://github.com/perminder-klair/subwave/issues/2200)) ([e06e48b](https://github.com/perminder-klair/subwave/commit/e06e48b7879bbf5bf0d7a506667c3ac4f07bdf3d)), closes [#2195](https://github.com/perminder-klair/subwave/issues/2195)
* **scheduler:** roll the show at the station's top of the hour, not the container's ([#2246](https://github.com/perminder-klair/subwave/issues/2246)) ([29df0d2](https://github.com/perminder-klair/subwave/commit/29df0d23f42d7091c86c5137a5ee230c52043f51)), closes [#2234](https://github.com/perminder-klair/subwave/issues/2234)
* **search:** Tavily and Brave refuse another provider's key in the shared slot ([#2231](https://github.com/perminder-klair/subwave/issues/2231)) ([b4d5d59](https://github.com/perminder-klair/subwave/commit/b4d5d59331284a9482beb06a2647c618cc5aecec)), closes [#2223](https://github.com/perminder-klair/subwave/issues/2223)
* **stems:** drop the sweep warning's claim that nothing is evicted ([#2230](https://github.com/perminder-klair/subwave/issues/2230)) ([533b7b3](https://github.com/perminder-klair/subwave/commit/533b7b3d682c5c69d93c24d234d5089bc6a7cb4f)), closes [#2225](https://github.com/perminder-klair/subwave/issues/2225)
* **stems:** keep the budget figure when a replaced file drops its stems ([7b97a09](https://github.com/perminder-klair/subwave/commit/7b97a09b5f2e67d5fa45a833467cf35649b2059e))
* **stems:** release a quarantined stem dir only for the same recording ([#2228](https://github.com/perminder-klair/subwave/issues/2228)) ([9721211](https://github.com/perminder-klair/subwave/commit/97212119d66a8c8bcacf839c41ad64f142457a7e)), closes [#2224](https://github.com/perminder-klair/subwave/issues/2224)
* **web,app:** the right station password tunes a stopped listener back in ([#2217](https://github.com/perminder-klair/subwave/issues/2217)) ([1aa7c34](https://github.com/perminder-klair/subwave/commit/1aa7c345496db3a00e4fe3088f153ba9c5aa242f))
* **web:** back off a connection that dies just after it starts playing ([#2194](https://github.com/perminder-klair/subwave/issues/2194)) ([bc5c125](https://github.com/perminder-klair/subwave/commit/bc5c12573c4922cb1e158487395ab6bdcb5401f9))
* **web:** the Stats page uses the admin's type scale ([#2212](https://github.com/perminder-klair/subwave/issues/2212)) ([d101562](https://github.com/perminder-klair/subwave/commit/d10156207c68e2bab28faf47307ec2c7aad48f37))


### Performance

* **library:** show filters answer from the row they are given ([#2245](https://github.com/perminder-klair/subwave/issues/2245)) ([fc6b69f](https://github.com/perminder-klair/subwave/commit/fc6b69f8b39303a6b68d3eec0d1a1b0fe5ced714)), closes [#2235](https://github.com/perminder-klair/subwave/issues/2235)


### Documentation

* **library:** document the replaced-file answers and their limits ([3a0fa5b](https://github.com/perminder-klair/subwave/commit/3a0fa5b25fcb37eca6c7cbe49c71870ca8c28c1d))
* **library:** say how to read the file facts, and what a backup now holds ([4656742](https://github.com/perminder-klair/subwave/commit/4656742861923f829dd52172449769315fbbbb15))
* **schemas:** correct the count of converted settings keys ([9e4411e](https://github.com/perminder-klair/subwave/commit/9e4411e2a57f4ee2f0431edceb93d3aef4f7a1fe))


### Refactors

* **library:** clear facet rows through deleteFacetRows, and fix stale comments ([58fa18b](https://github.com/perminder-klair/subwave/commit/58fa18b7ffc93e14f873984737458ebecd6ede1f))
* **music:** ask one place whether Navidrome's own API may be used ([8273a63](https://github.com/perminder-klair/subwave/commit/8273a63aa0e25a579bf087d0d611efde1b018c79))

## [1.29.0](https://github.com/perminder-klair/subwave/compare/v1.28.0...v1.29.0) (2026-10-31)


### Features

* **admin:** show a Keenable key that lives only in .env ([#2148](https://github.com/perminder-klair/subwave/issues/2148)) ([691cedd](https://github.com/perminder-klair/subwave/commit/691cedd8b0332e55d500e955f096903d21775e0d))
* **app:** edit or remove a saved station login, and say when it's rejected ([#2119](https://github.com/perminder-klair/subwave/issues/2119)) ([cc103c9](https://github.com/perminder-klair/subwave/commit/cc103c9c0c2bc736c94bbc6cacfde46ff1363b08))
* **app:** keep a playback log in store builds that a listener can share ([#2156](https://github.com/perminder-klair/subwave/issues/2156)) ([8864876](https://github.com/perminder-klair/subwave/commit/886487638342b7e7aba80fbb45573fb1255cba2e))
* **queue:** length and air-time forecast on /state queue items ([#2146](https://github.com/perminder-klair/subwave/issues/2146)) ([fb62a2f](https://github.com/perminder-klair/subwave/commit/fb62a2f64c8af6d4b52ba9139fd34b62bac8306d))
* **search:** Keenable as a web-search backend ([#1902](https://github.com/perminder-klair/subwave/issues/1902)) ([d996919](https://github.com/perminder-klair/subwave/commit/d99691922b263f630a09a15a827d5026806755ec))
* **stats:** rebuild the Stats page as a numbered front page with a weekly recap ([#2123](https://github.com/perminder-klair/subwave/issues/2123)) ([82e31b1](https://github.com/perminder-klair/subwave/commit/82e31b19157af5c74e95f35d168e97ff2bef17fc))
* **stats:** replace the numbered section rules with a tuner dial ([#2167](https://github.com/perminder-klair/subwave/issues/2167)) ([de09d8f](https://github.com/perminder-klair/subwave/commit/de09d8f2a4117f20c59a087bd1b13375442b0029))
* **transitions:** optional equal-power curve for plain crossfades ([#2002](https://github.com/perminder-klair/subwave/issues/2002)) ([4dd559a](https://github.com/perminder-klair/subwave/commit/4dd559a4ee2568baf2df3caa9907613506341999))
* **web:** group the provider pickers by kind, gateways as one-line rows ([#2126](https://github.com/perminder-klair/subwave/issues/2126)) ([46de52e](https://github.com/perminder-klair/subwave/commit/46de52eef8bcdf1a5e6a8faddf10558aa38cbf2f))


### Bug Fixes

* **admin:** count wrong guesses, not requests, and let the operator turn the lockout off ([#2165](https://github.com/perminder-klair/subwave/issues/2165)) ([b41a344](https://github.com/perminder-klair/subwave/commit/b41a3442e590d3fa106dd573b7c4bcb48f21fdc9))
* **admin:** refuse a key with a control character before probing it ([#2145](https://github.com/perminder-klair/subwave/issues/2145)) ([bc17397](https://github.com/perminder-klair/subwave/commit/bc1739780c8e56f37e712bb4d022645361d69584))
* **app:** abort a stalled station body at its deadline, and let a caller's abort reach it ([#2172](https://github.com/perminder-klair/subwave/issues/2172)) ([c92f5f9](https://github.com/perminder-klair/subwave/commit/c92f5f9756e629652789b06ba62c95879b4ea6da))
* **app:** close the playback log's redaction gaps, and let no log line cost playback ([#2171](https://github.com/perminder-klair/subwave/issues/2171)) ([d0927da](https://github.com/perminder-klair/subwave/commit/d0927da023f860cfe711f2bcefe785c22154ed7d))
* **app:** give every station body read a deadline, and rename refusalBody ([#2174](https://github.com/perminder-klair/subwave/issues/2174)) ([f0d4432](https://github.com/perminder-klair/subwave/commit/f0d44323ff80cacdfab10cd1eb0e255f7d7b27ab))
* **app:** keep checking a stuck station login, and refuse only on a Basic challenge ([#2137](https://github.com/perminder-klair/subwave/issues/2137)) ([66c1ce6](https://github.com/perminder-klair/subwave/commit/66c1ce6021c7c943565c8ba401d2f4c3a0b2b9f5)), closes [#2114](https://github.com/perminder-klair/subwave/issues/2114)
* **app:** keep only Apple's port types in a route line ([#2173](https://github.com/perminder-klair/subwave/issues/2173)) ([a1ecde6](https://github.com/perminder-klair/subwave/commit/a1ecde64264855abc71dcc9d4c2b4ae16f0b89b6))
* **app:** keep re-checking a stuck station password, and forget it only on the controller's refusal ([#2152](https://github.com/perminder-klair/subwave/issues/2152)) ([65b44d3](https://github.com/perminder-klair/subwave/commit/65b44d3f9c3153ba6582a6308e21f75e34d23bf8))
* **app:** re-send the lock-screen card only when it changes, and probe the live dot with the saved login ([#2151](https://github.com/perminder-klair/subwave/issues/2151)) ([247a21d](https://github.com/perminder-klair/subwave/commit/247a21d005a3adc3b9bf62a0cf46e586f4b76080))
* **app:** reload the live stream only when its media clock has stalled ([#2121](https://github.com/perminder-klair/subwave/issues/2121)) ([b3f2fa1](https://github.com/perminder-klair/subwave/commit/b3f2fa1425303d55289a8e6a309a759d414cf14a))
* **app:** send a remote Play through the stream recovery, and back off a hung reload ([#2155](https://github.com/perminder-klair/subwave/issues/2155)) ([73a4959](https://github.com/perminder-klair/subwave/commit/73a4959a2788f738c4ac4975e73c58cab0a23d9a))
* **app:** send the lock-screen cover on an item's first playing, not at load ([#2168](https://github.com/perminder-klair/subwave/issues/2168)) ([1ac76b7](https://github.com/perminder-klair/subwave/commit/1ac76b77f7ff2fbf02d4cae94263aa5f2d965cce)), closes [#2162](https://github.com/perminder-klair/subwave/issues/2162)
* **app:** stop the synced lyrics crashing the app on Android ([#2100](https://github.com/perminder-klair/subwave/issues/2100)) ([45725ad](https://github.com/perminder-klair/subwave/commit/45725ad7e7b76279bf75b6a7e457c7691ec85f8a))
* **broadcast:** advertise the rendered listener buffer, and hand Liquidsoap the burst's bitrate ([#2158](https://github.com/perminder-klair/subwave/issues/2158)) ([2411ffa](https://github.com/perminder-klair/subwave/commit/2411ffa4a2f88ebe35554e5d10c90f382ce43b3b))
* **broadcast:** harden the marker writers and the bitrate handoff, in both scripts ([#2170](https://github.com/perminder-klair/subwave/issues/2170)) ([b83dde7](https://github.com/perminder-klair/subwave/commit/b83dde76a9a3e4ce0f5922ec5c23ddef535bd343))
* **broadcast:** read radio.liq's Opus encoder the way the CBR test does, in both scripts ([#2175](https://github.com/perminder-klair/subwave/issues/2175)) ([00a7eeb](https://github.com/perminder-klair/subwave/commit/00a7eeb5284267d86eb607169be8989c92bb30e9))
* **controller:** wake an idle station within a second of a listener tuning in ([#2109](https://github.com/perminder-klair/subwave/issues/2109)) ([9394ecd](https://github.com/perminder-klair/subwave/commit/9394ecdeee5cf6fc548aef1267d2feb343bb7ecc))
* **dj:** stop naming a compilation's title as the song's album ([#2120](https://github.com/perminder-klair/subwave/issues/2120)) ([4cc9ada](https://github.com/perminder-klair/subwave/commit/4cc9ada2f73a7ae7396aa010b98dc60a58534bc2)), closes [#2117](https://github.com/perminder-klair/subwave/issues/2117)
* **dj:** stop the location grounding naming a place the operator dropped ([#2110](https://github.com/perminder-klair/subwave/issues/2110)) ([cd7977f](https://github.com/perminder-klair/subwave/commit/cd7977fc0323f35449225eaac026a34fce67f06d))
* **liquidsoap:** encode the Opus mount as hard CBR so its burst is time-sized ([#2157](https://github.com/perminder-klair/subwave/issues/2157)) ([fd35a85](https://github.com/perminder-klair/subwave/commit/fd35a854f2b9734ca87af2c295bee36e78a1670a))
* **llm:** fail over when Gemini says "models/&lt;id&gt; is not found" ([#2108](https://github.com/perminder-klair/subwave/issues/2108)) ([b3244f0](https://github.com/perminder-klair/subwave/commit/b3244f02f9e1524fb2ee3f53bec8ed481b52401f))
* **llm:** retry OpenRouter's "reasoning is mandatory" rejection at minimal effort ([#2107](https://github.com/perminder-klair/subwave/issues/2107)) ([1bea8b6](https://github.com/perminder-klair/subwave/commit/1bea8b680218dadf344cce37bbfe9fcf37375134))
* pin the /station-auth contract, read radio.liq's comments in the Opus check, and cover the playback log in the privacy policy ([#2169](https://github.com/perminder-klair/subwave/issues/2169)) ([2def860](https://github.com/perminder-klair/subwave/commit/2def860d6ae6a1cea69dff88f63b4333e1b8c992))
* **providers:** AI Gateway onboarding test, Requesty Test key, Keenable key copy ([#2122](https://github.com/perminder-klair/subwave/issues/2122)) ([60d5dd0](https://github.com/perminder-klair/subwave/commit/60d5dd0be1839da118c08f55788edec78487aeaf))
* **providers:** small follow-ups from the provider catalogue PRs ([#2135](https://github.com/perminder-klair/subwave/issues/2135)) ([84d8f93](https://github.com/perminder-klair/subwave/commit/84d8f931eedeefddb3d1b9125a63c4b4f2de2b35))
* **requests:** stop refusing dedications as unsupported conditions ([#2149](https://github.com/perminder-klair/subwave/issues/2149)) ([572cbf2](https://github.com/perminder-klair/subwave/commit/572cbf2eda6aa49ba48582862b1008dd38c71ce8)), closes [#2133](https://github.com/perminder-klair/subwave/issues/2133)
* **settings:** strip control characters from a secret as it is saved ([#2153](https://github.com/perminder-klair/subwave/issues/2153)) ([da39505](https://github.com/perminder-klair/subwave/commit/da3950521759b7a7672e83f1de9d536cdb3a8e9b))
* **tts:** expand £/€ amounts, clock meridiems and No. into spoken forms ([#2104](https://github.com/perminder-klair/subwave/issues/2104)) ([6bd7444](https://github.com/perminder-klair/subwave/commit/6bd74445e3dffde14f6ca2d8521245f1d85f1c9d)), closes [#2103](https://github.com/perminder-klair/subwave/issues/2103)
* **tts:** level Chatterbox, build the tts-heavy sidecar on arm64, update PocketTTS to 4.0.1 ([#2105](https://github.com/perminder-klair/subwave/issues/2105)) ([81275f6](https://github.com/perminder-klair/subwave/commit/81275f647091ee20318b91bfae12f3f6ae2ac370))
* **web:** ask again about a saved station password while the player is stuck ([#2186](https://github.com/perminder-klair/subwave/issues/2186)) ([7b41c8f](https://github.com/perminder-klair/subwave/commit/7b41c8ff6a1d75610bc10376afcd0cc379633aec))
* **web:** keep the station password prompt above every skin, and lock the skin beneath it ([#2187](https://github.com/perminder-klair/subwave/issues/2187)) ([b6f2eab](https://github.com/perminder-klair/subwave/commit/b6f2eabfed6df433fe75abfa8fb7408a3de11264))
* **web:** make the listener drawer and top bar opaque wherever their blur is stripped ([#2147](https://github.com/perminder-klair/subwave/issues/2147)) ([655149e](https://github.com/perminder-klair/subwave/commit/655149ea1b87d7603b0714078cd773ec1219b424)), closes [#2132](https://github.com/perminder-klair/subwave/issues/2132)
* **web:** reconnect after the stream ends, and keep watching a stall ([#2188](https://github.com/perminder-klair/subwave/issues/2188)) ([bad6ef8](https://github.com/perminder-klair/subwave/commit/bad6ef804bddd4606726d7ba054ecd7df1bfa7ee))
* **web:** size provider card columns by group, against the picker's width ([#2154](https://github.com/perminder-klair/subwave/issues/2154)) ([a0fbb50](https://github.com/perminder-klair/subwave/commit/a0fbb504622dc7be392c5d78076139802a1f5b68))
* **web:** skip a woken station's stale idle silence on tune-in ([#2125](https://github.com/perminder-klair/subwave/issues/2125)) ([1fd51ee](https://github.com/perminder-klair/subwave/commit/1fd51ee19c7ee2f914a817f884df0cce70f50500))
* **web:** trust only the controller's answers at the station gate, and keep a password it can't check ([#2176](https://github.com/perminder-klair/subwave/issues/2176)) ([5f61612](https://github.com/perminder-klair/subwave/commit/5f616122cabc87afb89c42a7f8814a19417a47dc))


### Documentation

* **manual:** add LFM3 1.7B to the model bench table ([#2144](https://github.com/perminder-klair/subwave/issues/2144)) ([22c809f](https://github.com/perminder-klair/subwave/commit/22c809f7dc0161841443b767cc37beb10cc75f9f))


### Refactors

* **providers:** one provider catalogue for the controller, web and CLI ([#2124](https://github.com/perminder-klair/subwave/issues/2124)) ([48e5937](https://github.com/perminder-klair/subwave/commit/48e5937a0d4a9170e5785b38dd84a3c69d8ad674))

## [1.28.0](https://github.com/perminder-klair/subwave/compare/v1.27.0...v1.28.0) (2026-10-26)


### Features

* **app:** show synced lyrics on the Live page ([#2088](https://github.com/perminder-klair/subwave/issues/2088)) ([90c1777](https://github.com/perminder-klair/subwave/commit/90c1777bb9c08b396c4ee2d090a5b3a1a8aa7f9b))
* **axo:** draw AXO-1 in pen again ([#2075](https://github.com/perminder-klair/subwave/issues/2075)) ([1210f4f](https://github.com/perminder-klair/subwave/commit/1210f4f9253f2b4029cb24c9b8d7a782ff75540e))
* **dash:** show the playing file's format and rate next to the track ([#2010](https://github.com/perminder-klair/subwave/issues/2010)) ([eba648a](https://github.com/perminder-klair/subwave/commit/eba648a8cfc7a57ea07e686b1e0b5c44f4109900))
* expose current track lyrics to players ([#1316](https://github.com/perminder-klair/subwave/issues/1316)) ([c4ef3d7](https://github.com/perminder-klair/subwave/commit/c4ef3d75ab53ff7a8e897abdb8fb4274161c1bd1))
* **jingles:** opt-in station IDs over song openings ([#2009](https://github.com/perminder-klair/subwave/issues/2009)) ([7f4b96e](https://github.com/perminder-klair/subwave/commit/7f4b96e853eb287860d0934e3f22ed63cc57f3fb))
* **library:** the whole run log on the Library page, and a file per run ([#2063](https://github.com/perminder-klair/subwave/issues/2063)) ([ae0eb06](https://github.com/perminder-klair/subwave/commit/ae0eb06c35b5c8693ba72d4907f945f6ade38fa3))
* **lyrics:** LRCLIB fallback, and synced lyrics in the Classic and Drift skins ([#2074](https://github.com/perminder-klair/subwave/issues/2074)) ([a433b1f](https://github.com/perminder-klair/subwave/commit/a433b1f74f4c8d4ec271c58e82f9af2052ef1428))
* **lyrics:** lyrics on by default, and look tracks up on LRCLIB when queued ([#2082](https://github.com/perminder-klair/subwave/issues/2082)) ([b1e6181](https://github.com/perminder-klair/subwave/commit/b1e61819ac93fa578f8b4353a0118293cc53079c))


### Bug Fixes

* **dj:** drop hourly tone that asks for the dark ([#2056](https://github.com/perminder-klair/subwave/issues/2056)) ([0cabbad](https://github.com/perminder-klair/subwave/commit/0cabbadf2939750048ba7a2d9597c5ac629a34b8))
* **liquidsoap:** compensate liq_cue_in's codec-frame landing at the stem-blend clip → Y seam ([#2078](https://github.com/perminder-klair/subwave/issues/2078)) ([09692ec](https://github.com/perminder-klair/subwave/commit/09692ecef96f15e69565210ead15da95c7f76b4a))
* **liquidsoap:** start an early MP3 Y sooner at the stem-blend clip → Y seam ([#2077](https://github.com/perminder-klair/subwave/issues/2077)) ([#2086](https://github.com/perminder-klair/subwave/issues/2086)) ([f5a055b](https://github.com/perminder-klair/subwave/commit/f5a055b1170bb0d945a4c9095eed9898aa244f7d))
* **lyrics:** give lyrics the phone screen on the Classic skin ([#2085](https://github.com/perminder-klair/subwave/issues/2085)) ([d640883](https://github.com/perminder-klair/subwave/commit/d6408836384826ce4b3b23c53ce625dec866a565))
* **web:** fit the appearance modal to the mobile viewport ([#2084](https://github.com/perminder-klair/subwave/issues/2084)) ([bc219b7](https://github.com/perminder-klair/subwave/commit/bc219b7fe9495e3d65b30dd40157840227c9ffe4))


### Documentation

* **news:** lyrics are on by default, and LRCLIB is asked when a song is queued ([#2083](https://github.com/perminder-klair/subwave/issues/2083)) ([9c2b54d](https://github.com/perminder-klair/subwave/commit/9c2b54d0265df1ff760d7a54a62cc9c630cb4378))
* **news:** sing along with the station, a dispatch on synced lyrics ([#2079](https://github.com/perminder-klair/subwave/issues/2079)) ([37528d6](https://github.com/perminder-klair/subwave/commit/37528d6554a47c758583c169bef012e277bd1d1c))

## [1.27.0](https://github.com/perminder-klair/subwave/compare/v1.26.0...v1.27.0) (2026-10-22)


### Features

* **axo:** build AXO-1 in Unit SW-9's hardware, as Cipher-3 is ([#2050](https://github.com/perminder-klair/subwave/issues/2050)) ([598cd42](https://github.com/perminder-klair/subwave/commit/598cd4263c854c7e4bd2898d13b980b5f4636260))
* **cipher:** build Cipher-3 in Unit SW-9's hardware, every depth at 30° ([#2038](https://github.com/perminder-klair/subwave/issues/2038)) ([6943b0c](https://github.com/perminder-klair/subwave/commit/6943b0cbacb3cb17df73d1f761e9cb18fea4efe2))
* **themes:** replace Signal and Flare with Phosphor and Riso ([#2034](https://github.com/perminder-klair/subwave/issues/2034)) ([9237842](https://github.com/perminder-klair/subwave/commit/923784291df3f8c38861f2038cd0e088d057f8d0))
* **tty:** ANSI landscapes in focus mode, a scope pane and an ASCII cover ([#2051](https://github.com/perminder-klair/subwave/issues/2051)) ([603464a](https://github.com/perminder-klair/subwave/commit/603464ab54c827209cb684be992402bcaf5c3faa))
* **web:** booth glass for the admin sidebar and top bar ([#2054](https://github.com/perminder-klair/subwave/issues/2054)) ([642696f](https://github.com/perminder-klair/subwave/commit/642696f9ca536c88971ddb83acb59734929b884e))
* **web:** focus modes for the AXO and Platter skins ([#2037](https://github.com/perminder-klair/subwave/issues/2037)) ([a036c60](https://github.com/perminder-klair/subwave/commit/a036c606505d0191885d0f26db78604e1190f8f8))
* **web:** give DJ Doc moods, an isometric look and one buddy per page ([#2053](https://github.com/perminder-klair/subwave/issues/2053)) ([77491ad](https://github.com/perminder-klair/subwave/commit/77491ad38ebedd760d204d4f81140f04dc92cd55))
* **web:** merge the Dash's Never play into one Skip button ([#2052](https://github.com/perminder-klair/subwave/issues/2052)) ([6f1ea01](https://github.com/perminder-klair/subwave/commit/6f1ea015bc552cef54133a9a260caf00df6b264e))
* **web:** redesign the Appearance menu with theme specimens and skin miniatures ([#2035](https://github.com/perminder-klair/subwave/issues/2035)) ([1426c9f](https://github.com/perminder-klair/subwave/commit/1426c9f0e533813a997b9628c90629099a32da24))
* **web:** serve /llms.txt for language models ([#2045](https://github.com/perminder-klair/subwave/issues/2045)) ([88a5dec](https://github.com/perminder-klair/subwave/commit/88a5dece89c4ee92697de0183a51dc1876fecf0a))
* **web:** the Observatory follows the theme, wears booth glass and folds its sides ([#2055](https://github.com/perminder-klair/subwave/issues/2055)) ([2e0d8e3](https://github.com/perminder-klair/subwave/commit/2e0d8e3303cd56686f6fee95057aa4753c3f375a))


### Bug Fixes

* **platter:** stop the record turning when the player stops ([#2036](https://github.com/perminder-klair/subwave/issues/2036)) ([980dd44](https://github.com/perminder-klair/subwave/commit/980dd44dedaf20c1ac37fd524df1f1b910a7f59a))
* **web:** bring the lite mode toggle back to the Appearance menu ([#2057](https://github.com/perminder-klair/subwave/issues/2057)) ([2d5b30f](https://github.com/perminder-klair/subwave/commit/2d5b30fe724f1dc6479688ed64e931683cf52fca))
* **web:** raised keys keep their depth on dark themes ([#2039](https://github.com/perminder-klair/subwave/issues/2039)) ([ef8bf24](https://github.com/perminder-klair/subwave/commit/ef8bf24fa2304a69398ff1aa615895a0ff66c3b9))
* **web:** sharpen Riso, smooth the first Appearance open, and line up the skin bars ([#2049](https://github.com/perminder-klair/subwave/issues/2049)) ([bacbaf6](https://github.com/perminder-klair/subwave/commit/bacbaf6173821cfb415b098f3c223144e2334cbe))
* **web:** skin miniatures and Press Run plates show Cipher's and Platter's current looks ([#2040](https://github.com/perminder-klair/subwave/issues/2040)) ([2704113](https://github.com/perminder-klair/subwave/commit/2704113ede2030b0dccdd8a32ca8761278eb66d1))


### Performance

* **web:** keep Cipher and Unit SW-9 smooth on iPad Safari ([#2061](https://github.com/perminder-klair/subwave/issues/2061)) ([1f178bb](https://github.com/perminder-klair/subwave/commit/1f178bb4444cd34f8cb4402e42d4b69296667c14))
* **web:** lighten the AXO and Platter skins for iPad Safari ([#2060](https://github.com/perminder-klair/subwave/issues/2060)) ([a04f7da](https://github.com/perminder-klair/subwave/commit/a04f7da70ee60fb783e43bc6d99f3c36ef7c2c71))
* **web:** make the TTY skin cheap enough for iPad Safari ([#2059](https://github.com/perminder-klair/subwave/issues/2059)) ([0b26db2](https://github.com/perminder-klair/subwave/commit/0b26db26695bcf53688043f4be8a0f301935093c))
* **web:** stop Classic, Drift and Subamp repainting on iPad Safari ([#2062](https://github.com/perminder-klair/subwave/issues/2062)) ([3f60641](https://github.com/perminder-klair/subwave/commit/3f606418f84de30182c56cb67b8aa1b2417dec79))
* **web:** stop Safari re-filtering the whole player, rewriting the theme every 30 s, and blanking skin switches ([#2058](https://github.com/perminder-klair/subwave/issues/2058)) ([19d3392](https://github.com/perminder-klair/subwave/commit/19d3392c8c21c5972a672037cae0fb9dbe414e96))


### Documentation

* add CREDITS.md for the packages, models and services SUB/WAVE uses ([#2044](https://github.com/perminder-klair/subwave/issues/2044)) ([ac9b3ee](https://github.com/perminder-klair/subwave/commit/ac9b3eef7f5851235c942924ded2ac7f667c6774))
* **news:** dress up your radio, a dispatch on the eight skins and themes ([#2065](https://github.com/perminder-klair/subwave/issues/2065)) ([2d72093](https://github.com/perminder-klair/subwave/commit/2d7209378670ec248fad6697fd2202273819be2c))
* trim the CLAUDE.md files and fix stale internals text ([#2042](https://github.com/perminder-klair/subwave/issues/2042)) ([37b0971](https://github.com/perminder-klair/subwave/commit/37b09715ce56e61e7b14ffe1e95c393eac7ddba1))

## [1.26.0](https://github.com/perminder-klair/subwave/compare/v1.25.0...v1.26.0) (2026-10-21)


### Features

* **dash:** never play the track on air, from the Dash ([#2011](https://github.com/perminder-klair/subwave/issues/2011)) ([88f2a41](https://github.com/perminder-klair/subwave/commit/88f2a41689e46790e4acfbdaf78e6e01b65c0e34))
* **library:** query language in the Library tab search ([#1955](https://github.com/perminder-klair/subwave/issues/1955)) ([9acf334](https://github.com/perminder-klair/subwave/commit/9acf3344f57d0d31fcd85f1a7783aba9cf80a938))
* **picker:** opt-in genre run guard for the Agentic picker ([#2007](https://github.com/perminder-klair/subwave/issues/2007)) ([d9652ea](https://github.com/perminder-klair/subwave/commit/d9652ea6bf56995e6a7b901374713575877f60fe))
* **skip:** let /dj/skip refuse when the expected track is no longer on air ([#2023](https://github.com/perminder-klair/subwave/issues/2023)) ([bcc3a93](https://github.com/perminder-klair/subwave/commit/bcc3a932fa6cd0c6c0d1279ef8112869ce50703a))
* **web:** give AXO-1 depth — a real dust cover, rack joints that meet, raised controls ([#2013](https://github.com/perminder-klair/subwave/issues/2013)) ([13518df](https://github.com/perminder-klair/subwave/commit/13518df569bcda31492f5d459221e4821bed0fc2))


### Bug Fixes

* **app:** keep Android metadata updating behind the lock screen ([#2012](https://github.com/perminder-klair/subwave/issues/2012)) ([d2d84a1](https://github.com/perminder-klair/subwave/commit/d2d84a16541625353ee8e437291613d607d66800))
* **controller:** drop stale programme on resume ([#1925](https://github.com/perminder-klair/subwave/issues/1925)) ([6bebad7](https://github.com/perminder-klair/subwave/commit/6bebad7a1e6eb3ff72443abd189bfed6e9e5e8e5))
* **controller:** run llm-bench and leanings:replay on a disposable state copy ([#2025](https://github.com/perminder-klair/subwave/issues/2025)) ([20ff360](https://github.com/perminder-klair/subwave/commit/20ff36089ae28e7afcdea3af3172827c69e8f57f))
* **controller:** run test:llm and test:connect through the test runner ([#2020](https://github.com/perminder-klair/subwave/issues/2020)) ([3c44a52](https://github.com/perminder-klair/subwave/commit/3c44a52f29eececcd34e2180980c926592261ccc))
* **dash:** decide the never-play skip on the refetch's own answer ([#2022](https://github.com/perminder-klair/subwave/issues/2022)) ([e7789c6](https://github.com/perminder-klair/subwave/commit/e7789c6f4dee98ea3141043694f8fda53cc19391))
* **jingles:** reload the mixer's jingle rotate after every playlist write ([#2021](https://github.com/perminder-klair/subwave/issues/2021)) ([101ab54](https://github.com/perminder-klair/subwave/commit/101ab547cce760a15aa812d8f2d5a982d81c2cac))
* **liquidsoap:** a jingle that has started plays to its end, and a back-to-back jingle carries its wait ([#2028](https://github.com/perminder-klair/subwave/issues/2028)) ([aaaea56](https://github.com/perminder-klair/subwave/commit/aaaea562393f19afeb6e591f226f88d465ad20ac))
* **liquidsoap:** write the jingle marker where a jingle goes on air ([#2027](https://github.com/perminder-klair/subwave/issues/2027)) ([be8b6ba](https://github.com/perminder-klair/subwave/commit/be8b6bafa08147ca60f6fd0552bdc9e7783c0ff3))
* **requests:** preserve named recordings and recover honest alternatives ([#1965](https://github.com/perminder-klair/subwave/issues/1965)) ([704fa06](https://github.com/perminder-klair/subwave/commit/704fa06eb075ce10d0edcfba29ff00338598cd84))


### Performance

* **analyzer:** add DEMUCS_OVERLAP knob ([#2014](https://github.com/perminder-klair/subwave/issues/2014)) ([0447bc4](https://github.com/perminder-klair/subwave/commit/0447bc45284dd5a701650df4128285339e6925d8))

## [1.25.0](https://github.com/perminder-klair/subwave/compare/v1.24.0...v1.25.0) (2026-10-18)


### Features

* **analyze:** planned runs speak the facet protocol ([#1920](https://github.com/perminder-klair/subwave/issues/1920)) ([b5d1c4c](https://github.com/perminder-klair/subwave/commit/b5d1c4c159d5146239a9a933d36397a681fd1039))
* **llm:** swap the primary and backup LLM in one press, with a fit warning for the agentic routes ([#1970](https://github.com/perminder-klair/subwave/issues/1970)) ([b5fe41b](https://github.com/perminder-klair/subwave/commit/b5fe41bea6975ff38ec40397b6a57d42f7c906b6))
* **web:** mark the station's current time on the schedule board ([#1938](https://github.com/perminder-klair/subwave/issues/1938)) ([a73d3d4](https://github.com/perminder-klair/subwave/commit/a73d3d45b08fa6dbada61ed446f5d99ed4484db4))


### Bug Fixes

* **blocklist:** resolve playlist-rule members without the blocklist filter ([#1945](https://github.com/perminder-klair/subwave/issues/1945)) ([0b7f674](https://github.com/perminder-klair/subwave/commit/0b7f67419018465d8cf132d28c18b7c643de9350))
* **dash:** DJ Latency reads successful calls only, and says when some failed ([#1972](https://github.com/perminder-klair/subwave/issues/1972)) ([1494fb0](https://github.com/perminder-klair/subwave/commit/1494fb003bd6cb2896e107aaec6475dd9e64e603))
* **dj-agent:** an album re-pick never lands on the on-air artist ([#1981](https://github.com/perminder-klair/subwave/issues/1981)) ([e1b1a10](https://github.com/perminder-klair/subwave/commit/e1b1a10e34af18639a9ff30f0be9cf865f1a4801))
* **dj-agent:** check a pick's note names the track it queued ([#1978](https://github.com/perminder-klair/subwave/issues/1978)) ([#1987](https://github.com/perminder-klair/subwave/issues/1987)) ([5bc0804](https://github.com/perminder-klair/subwave/commit/5bc0804b9d1f1fb252091310fbbb240cd6e794ab))
* **dj-agent:** end DJ-mode runs at a show change and keep journeys inside the show ([#1911](https://github.com/perminder-klair/subwave/issues/1911)) ([#1971](https://github.com/perminder-klair/subwave/issues/1971)) ([6adb679](https://github.com/perminder-klair/subwave/commit/6adb679c9a58c3eca3d1813c40d90639263bc9ea))
* **dj-agent:** give the Leanings review the show's lane on an Agentic journey pick ([#1977](https://github.com/perminder-klair/subwave/issues/1977)) ([#1985](https://github.com/perminder-klair/subwave/issues/1985)) ([aa9cd80](https://github.com/perminder-klair/subwave/commit/aa9cd8076a3864f8994e2dd178b0777cfea551d6))
* **dj-agent:** keep a pick note that names a credited title by its core ([#1995](https://github.com/perminder-klair/subwave/issues/1995)) ([9efb706](https://github.com/perminder-klair/subwave/commit/9efb706d5ff79c6c3677af8c59c44edd35ac6510))
* **dj-agent:** read a pick note's capitalised names against what the pick knows ([#2004](https://github.com/perminder-klair/subwave/issues/2004)) ([7cb507f](https://github.com/perminder-klair/subwave/commit/7cb507f517d7483c25c75918d1659804daddc357))
* **dj-agent:** when spacing relaxes, the artist heard longest ago plays ([#1982](https://github.com/perminder-klair/subwave/issues/1982)) ([e9e201a](https://github.com/perminder-klair/subwave/commit/e9e201a82ab0327d457c47e4967a4f9c6b6e3079))
* **library:** bound genre-suggestion staleness and key it on the walk's own inputs ([#1991](https://github.com/perminder-klair/subwave/issues/1991)) ([#1999](https://github.com/perminder-klair/subwave/issues/1999)) ([fbd01ff](https://github.com/perminder-klair/subwave/commit/fbd01ffda3d061e6e11f35a041c215eb427bf712))
* **liquidsoap:** align stem-blend clip seams on the cue lead, not the buffer ([#1933](https://github.com/perminder-klair/subwave/issues/1933)) ([8bbf68b](https://github.com/perminder-klair/subwave/commit/8bbf68b24af8a1511bc682c36390ccf894a74452))
* **llm:** fail over on a 5xx that survived same-leg retries, and remember a down primary ([#1923](https://github.com/perminder-klair/subwave/issues/1923)) ([462cdde](https://github.com/perminder-klair/subwave/commit/462cddea90953b29e16ee119af7f65237fa022cc))
* **llm:** say which way a native pass missed in its log line ([#1954](https://github.com/perminder-klair/subwave/issues/1954)) ([9d3b1af](https://github.com/perminder-klair/subwave/commit/9d3b1afdef24bd8210aff615e31db97e2b40dfe4))
* **mcp:** auto-detect the controller URL for the stdio server ([#1990](https://github.com/perminder-klair/subwave/issues/1990)) ([ea229bb](https://github.com/perminder-klair/subwave/commit/ea229bba6e9fd95cff8feb62706b35c7de117ab3))
* **mix:** stamp the length cap's cue-out only on tracks that run past it ([#1935](https://github.com/perminder-klair/subwave/issues/1935)) ([e74c56b](https://github.com/perminder-klair/subwave/commit/e74c56b25a677af1cfca3bbefefb243353ee5d26))
* **personas:** never read a Musical Leanings "avoid" line as a preference ([#1994](https://github.com/perminder-klair/subwave/issues/1994)) ([#2001](https://github.com/perminder-klair/subwave/issues/2001)) ([7b26de4](https://github.com/perminder-klair/subwave/commit/7b26de4fe5978a6be374243e12b45f9e86dc8c0a))
* **personas:** Remove no longer crashes the panel, and Delete persists immediately ([#1950](https://github.com/perminder-klair/subwave/issues/1950)) ([#1969](https://github.com/perminder-klair/subwave/issues/1969)) ([69a4283](https://github.com/perminder-klair/subwave/commit/69a42835beed68ca08dbf888e808a0e6fea98d72))
* **picker:** tolerate vocal bleed and widen strict discovery ([#1881](https://github.com/perminder-klair/subwave/issues/1881)) ([5b6ca54](https://github.com/perminder-klair/subwave/commit/5b6ca5452cad49d22063f9091fa317d70a0c8e95))
* **prompt-memory:** keep RAW /dj/say text out of later DJ prompts ([#1908](https://github.com/perminder-klair/subwave/issues/1908)) ([#1967](https://github.com/perminder-klair/subwave/issues/1967)) ([cc691a9](https://github.com/perminder-klair/subwave/commit/cc691a92e7da2b1ec5b3b2a0eb4d2f712467418a))
* **queue:** hand over to the coast when a dropped pick is past the re-pick budget ([#1975](https://github.com/perminder-klair/subwave/issues/1975)) ([#1988](https://github.com/perminder-klair/subwave/issues/1988)) ([cf4feaa](https://github.com/perminder-klair/subwave/commit/cf4feaa74ecc568ad366de831237a25a9b1fb15d))
* **queue:** rebuild the coast when picking stops for the token cap or auto-pick off ([#1992](https://github.com/perminder-klair/subwave/issues/1992)) ([#1997](https://github.com/perminder-klair/subwave/issues/1997)) ([a51ad71](https://github.com/perminder-klair/subwave/commit/a51ad71babe24b567d617d2fff13cf2834dfe48d))
* **recency:** one act spelled with a hyphen and with a space keys as one ([#1983](https://github.com/perminder-klair/subwave/issues/1983)) ([d0a0896](https://github.com/perminder-klair/subwave/commit/d0a089669a6eae1614cb41eee0b79af1222f4639))
* **requests:** a "more of this" ask names the on-air artist; an ask's own "for" is not a dedication ([#1979](https://github.com/perminder-klair/subwave/issues/1979)) ([#1989](https://github.com/perminder-klair/subwave/issues/1989)) ([f4b4abd](https://github.com/perminder-klair/subwave/commit/f4b4abd9c48f467e4295f9496ee9baae3f2b2d35))
* **requests:** check request lines name the track they queue ([#1918](https://github.com/perminder-klair/subwave/issues/1918)) ([#1974](https://github.com/perminder-klair/subwave/issues/1974)) ([bee3bb4](https://github.com/perminder-klair/subwave/commit/bee3bb4cf95da5a427ad68f1043923c68da2932b))
* **requests:** hold a request's stand-in to artist spacing ([#1979](https://github.com/perminder-klair/subwave/issues/1979)) ([#1984](https://github.com/perminder-klair/subwave/issues/1984)) ([db430ac](https://github.com/perminder-klair/subwave/commit/db430acc964804824b0df4cee40f038eb279e93d))
* **requests:** space a stand-in in the stateless request cascade ([#1993](https://github.com/perminder-klair/subwave/issues/1993)) ([#1998](https://github.com/perminder-klair/subwave/issues/1998)) ([3a89a82](https://github.com/perminder-klair/subwave/commit/3a89a82ee5aa2ca8d436a5bb7e8fe853145b1e17))
* **scheduler:** rebuild the coast when the DJ stops picking for an empty room ([#1975](https://github.com/perminder-klair/subwave/issues/1975)) ([#1980](https://github.com/perminder-klair/subwave/issues/1980)) ([095aecc](https://github.com/perminder-klair/subwave/commit/095aeccb936a296e295976d61155f0bb845b3ce4))
* **shows:** rotate a full playlist over its own airings, and stop the coast looping ([#1919](https://github.com/perminder-klair/subwave/issues/1919)) ([#1968](https://github.com/perminder-klair/subwave/issues/1968)) ([d75122f](https://github.com/perminder-klair/subwave/commit/d75122f007c6eb4d244228ed677d15eac270eb12))
* **voice:** level each clip at the mixer handoff ([#1899](https://github.com/perminder-klair/subwave/issues/1899)) ([44ea4c1](https://github.com/perminder-klair/subwave/commit/44ea4c107c5ea1fb45c857d68539ac0e5ed161d5))


### Performance

* **library:** keep admin library reads off the wide track rows ([#1937](https://github.com/perminder-klair/subwave/issues/1937)) ([#1973](https://github.com/perminder-klair/subwave/issues/1973)) ([c747650](https://github.com/perminder-klair/subwave/commit/c7476507297610d0e9b1722bce775527cd4ce0bc))
* **library:** walk genre suggestions in slices and answer from the last walk ([#1976](https://github.com/perminder-klair/subwave/issues/1976)) ([#1986](https://github.com/perminder-klair/subwave/issues/1986)) ([7c982d7](https://github.com/perminder-klair/subwave/commit/7c982d7c8de0af0ba59b0f9caba33494c2514281))
* **pick:** find and remove the pre-pick stall ([#1723](https://github.com/perminder-klair/subwave/issues/1723) follow-up) ([#1921](https://github.com/perminder-klair/subwave/issues/1921)) ([62a1a8b](https://github.com/perminder-klair/subwave/commit/62a1a8bd3266b3ef8f7a47e0b8413c7edef15240))


### Documentation

* retire Candidate Pool / pickerAgent wording after Track Shortlist ([#1687](https://github.com/perminder-klair/subwave/issues/1687)) ([#1953](https://github.com/perminder-klair/subwave/issues/1953)) ([d7e9c73](https://github.com/perminder-klair/subwave/commit/d7e9c73dcd43a04a6efd197f6208e236f1a93888))


### Refactors

* **silence-trim:** per-edge trim ceilings, 30 s head and 600 s tail ([#1962](https://github.com/perminder-klair/subwave/issues/1962)) ([64e147e](https://github.com/perminder-klair/subwave/commit/64e147ee7f8f60397748595f78d6c3d713abbf89))

## [1.24.0](https://github.com/perminder-klair/subwave/compare/v1.23.0...v1.24.0) (2026-10-15)


### Features

* **llm:** auto-detect an openai-compatible connection's mode, and flag a mismatch ([#1909](https://github.com/perminder-klair/subwave/issues/1909)) ([c05e11a](https://github.com/perminder-klair/subwave/commit/c05e11a60f1e613f79a35f86e1126e962e8986ce))
* **selection:** introduce Track Shortlist alongside Agentic Tools ([#1687](https://github.com/perminder-klair/subwave/issues/1687)) ([42e5382](https://github.com/perminder-klair/subwave/commit/42e538294d299ec80f8c55fa0b34386b2e5416d1))


### Bug Fixes

* **compose:** stop controller-only deploys recreating the mixer ([#1941](https://github.com/perminder-klair/subwave/issues/1941)) ([b9a5830](https://github.com/perminder-klair/subwave/commit/b9a58300ab62a209a97ab8e615e7676335602a0e))
* **dj-agent:** end a pick window on the user's side when a segment airs after the ask ([#1922](https://github.com/perminder-klair/subwave/issues/1922)) ([2a08f0c](https://github.com/perminder-klair/subwave/commit/2a08f0c6f1c7c4fcdf30fea451c955cfaccaa523))
* **dj-agent:** name individual acts, not whole credits, on the Agentic pick ask ([#1929](https://github.com/perminder-klair/subwave/issues/1929)) ([6fc38ac](https://github.com/perminder-klair/subwave/commit/6fc38ac69079f04410bb29629fc8a7f9631afbb1))
* **dj-agent:** name the guard's recent artists on the Agentic pick ask ([#1926](https://github.com/perminder-klair/subwave/issues/1926)) ([bb9c86c](https://github.com/perminder-klair/subwave/commit/bb9c86ce4f6f59e76a5b873d30ffdeed9945db8a))
* **llm:** accept the segment director's native "stay silent" without a tool call ([#1934](https://github.com/perminder-klair/subwave/issues/1934)) ([f668930](https://github.com/perminder-klair/subwave/commit/f6689303709d7501706a0d4a7b2f135f56d5125c))
* **llm:** carry the native run's tool results into the done-tool run ([#1944](https://github.com/perminder-klair/subwave/issues/1944)) ([fe1fce6](https://github.com/perminder-klair/subwave/commit/fe1fce68101843a073d8ab34c829a912e50fb780))
* **llm:** fail over on a retired model in one attempt, not three ([#1939](https://github.com/perminder-klair/subwave/issues/1939)) ([fbcacaf](https://github.com/perminder-klair/subwave/commit/fbcacaf80ab5ae3dd384802e39e609f93c4128ae))
* **llm:** never send the done-only recovery as assistant prefill ([#1916](https://github.com/perminder-klair/subwave/issues/1916)) ([40fd35b](https://github.com/perminder-klair/subwave/commit/40fd35b95edc5d2267674889187c6147cffedf5c))
* **llm:** record a pick the done-tool run rescued as the done-tool path ([#1949](https://github.com/perminder-klair/subwave/issues/1949)) ([710b3b6](https://github.com/perminder-klair/subwave/commit/710b3b66c8c3120afcfcd5d539438dfd33252281))
* **llm:** send a proxied Claude model its reasoning level in hosted mode ([#1915](https://github.com/perminder-klair/subwave/issues/1915)) ([8dfb87f](https://github.com/perminder-klair/subwave/commit/8dfb87f751ee0853e02a8b023651af11b2da7edf))
* **llm:** stop the agent re-exploring after a native miss, and cap the native leg's time ([#1948](https://github.com/perminder-klair/subwave/issues/1948)) ([de0450a](https://github.com/perminder-klair/subwave/commit/de0450a037101c3089a1ecef24eb45dff88219f6))
* **picker:** count a credit's second-position acts in artist spacing ([#1928](https://github.com/perminder-klair/subwave/issues/1928)) ([75d0898](https://github.com/perminder-klair/subwave/commit/75d08980bfafdfe259e3a269c8f463b926f4334a))
* **picker:** size a strict-filter show's no-repeat window from its own pool, and hand a small pool to the agent ([#1910](https://github.com/perminder-klair/subwave/issues/1910)) ([4a5e9ae](https://github.com/perminder-klair/subwave/commit/4a5e9aef2957b0aec4c559e7ed2bf43ef8303ef9))
* **shortlist:** leave recently-played artists out of the offered list ([#1940](https://github.com/perminder-klair/subwave/issues/1940)) ([c29d62d](https://github.com/perminder-klair/subwave/commit/c29d62d96487f93c26842ff35a4722e616fd4062))
* **shortlist:** leave the pick-anchor artist out of the offered list ([#1906](https://github.com/perminder-klair/subwave/issues/1906)) ([41c2ede](https://github.com/perminder-klair/subwave/commit/41c2edea167fa1319f981712867e91a4161b5634))
* **shortlist:** name a one-genre run so a multi-genre show doesn't drift ([#1907](https://github.com/perminder-klair/subwave/issues/1907)) ([defddac](https://github.com/perminder-klair/subwave/commit/defddac114927cc63d55b4185859813bfeae99aa))
* **shortlist:** say what emptied the list instead of blaming a model answer ([#1943](https://github.com/perminder-klair/subwave/issues/1943)) ([36a3293](https://github.com/perminder-klair/subwave/commit/36a32934f3ffc99cd838f472f6584781c477bb55))

## [1.23.0](https://github.com/perminder-klair/subwave/compare/v1.22.0...v1.23.0) (2026-10-13)


### Features

* **jingles:** choose the voice when creating a jingle ([254753a](https://github.com/perminder-klair/subwave/commit/254753ad9f84e065befffb1889e247f1f7eec360))
* **shows:** play a show's anchor playlist in order ([#1889](https://github.com/perminder-klair/subwave/issues/1889)) ([f40d283](https://github.com/perminder-klair/subwave/commit/f40d28303b9d94e752159559331239ee633e0800))
* **tts:** ElevenLabs v4 expression cues and model list ([#1893](https://github.com/perminder-klair/subwave/issues/1893)) ([4fd73de](https://github.com/perminder-klair/subwave/commit/4fd73def7f72daa7f46fb5757f94651d685de89e))


### Bug Fixes

* **admin:** show the Gemini notice only when Gemini is picked ([#1895](https://github.com/perminder-klair/subwave/issues/1895)) ([9b961e8](https://github.com/perminder-klair/subwave/commit/9b961e881d3100f8d012216e2a331fed1edb9993))
* **jingles:** make a short TTS jingle audible ([#1900](https://github.com/perminder-klair/subwave/issues/1900)) ([09c15f1](https://github.com/perminder-klair/subwave/commit/09c15f17216134e1e6e4c47ee2d1073bd285d829))
* **jingles:** tidy the edges of the jingle voice choice ([#1898](https://github.com/perminder-klair/subwave/issues/1898)) ([ee9ecb0](https://github.com/perminder-klair/subwave/commit/ee9ecb0df199b5ad707a76703ae6751b651b700c))
* **llm:** force discovery on the native pass's first step ([#1887](https://github.com/perminder-klair/subwave/issues/1887)) ([b0a2ad6](https://github.com/perminder-klair/subwave/commit/b0a2ad6fc83f9a08610fdef7b4554c3095566f5b))

## [1.22.0](https://github.com/perminder-klair/subwave/compare/v1.21.0...v1.22.0) (2026-10-11)


### Features

* **analyze:** per-facet analysis status and targeted runs ([#1840](https://github.com/perminder-klair/subwave/issues/1840)) ([7dbc57c](https://github.com/perminder-klair/subwave/commit/7dbc57ce8d60b435a302465c6db457d883a55908))
* **analyzer:** per-facet requests and a file AudioSource in the worker ([#1841](https://github.com/perminder-klair/subwave/issues/1841)) ([5d06d37](https://github.com/perminder-klair/subwave/commit/5d06d37b53945da9e5ad62949473dc17dd2ac07a))


### Bug Fixes

* **analyzer:** recycle idle lean worker ([#1874](https://github.com/perminder-klair/subwave/issues/1874)) ([9132a32](https://github.com/perminder-klair/subwave/commit/9132a32baaa1abbe34478818978bc46100f562a6))
* **app:** publish listener track progress to media sessions ([#1880](https://github.com/perminder-klair/subwave/issues/1880)) ([77377f4](https://github.com/perminder-klair/subwave/commit/77377f4e92645cee2cf80b3682a010aef7708dd3)), closes [#857](https://github.com/perminder-klair/subwave/issues/857)
* **broadcast:** let listeners share a username ([#1877](https://github.com/perminder-klair/subwave/issues/1877)) ([13271e2](https://github.com/perminder-klair/subwave/commit/13271e275a3ee07bc1152f5e16cfd5ab2ba15f91))
* **controller:** measure cloud mp3 clips instead of guessing ([#1871](https://github.com/perminder-klair/subwave/issues/1871)) ([3d335f7](https://github.com/perminder-klair/subwave/commit/3d335f788d53574164d2a030fc3b1d0ce497ffd1))
* **dj:** ground spoken place names in on-air location ([#1885](https://github.com/perminder-klair/subwave/issues/1885)) ([d95deee](https://github.com/perminder-klair/subwave/commit/d95deee8f9ff955a29a8f674beadc1afc6333ebc))
* **docker:** support Blackwell GPUs with cu128 analyzer wheels ([#1878](https://github.com/perminder-klair/subwave/issues/1878)) ([7334185](https://github.com/perminder-klair/subwave/commit/73341853c60631400d55ee3d23e87f2d06eb532a)), closes [#1340](https://github.com/perminder-klair/subwave/issues/1340) [#1738](https://github.com/perminder-klair/subwave/issues/1738)
* **doctor:** make markdown code legible and clarify settings ([#1883](https://github.com/perminder-klair/subwave/issues/1883)) ([9d1e568](https://github.com/perminder-klair/subwave/commit/9d1e568f7973022a970899f07ef5bae859b9893e)), closes [#1704](https://github.com/perminder-klair/subwave/issues/1704)
* **jingles:** pin uploaded audio to mixer sample rate ([#1882](https://github.com/perminder-klair/subwave/issues/1882)) ([1350cd4](https://github.com/perminder-klair/subwave/commit/1350cd4f1c16fa4e06326f0fb8a17a3a50ccffcc)), closes [#1688](https://github.com/perminder-klair/subwave/issues/1688)
* **loudness:** no boost for a track whose peak is unknown ([#1844](https://github.com/perminder-klair/subwave/issues/1844)) ([adcb609](https://github.com/perminder-klair/subwave/commit/adcb609308ae8f6420c5488064371c5b4fe32a46))
* **mcp:** publish tool output schemas without a $schema dialect ([#1838](https://github.com/perminder-klair/subwave/issues/1838)) ([992c98b](https://github.com/perminder-klair/subwave/commit/992c98bd087f49899673f40d4f90be90ebf839f1))
* **picker:** preserve predecessor flow context in agent re-picks ([#1884](https://github.com/perminder-klair/subwave/issues/1884)) ([b3e3957](https://github.com/perminder-klair/subwave/commit/b3e3957f5d57782c4b702ffa8ef48940b7908775)), closes [#1820](https://github.com/perminder-klair/subwave/issues/1820)
* **selection:** artist spacing sees an act inside a multi-artist credit ([#1847](https://github.com/perminder-klair/subwave/issues/1847)) ([2f804b6](https://github.com/perminder-klair/subwave/commit/2f804b6576631040832928255104ce4f69cdbc3b))
* **skills:** subwave-worktree-dev reads the root .env, not controller/.env ([#1845](https://github.com/perminder-klair/subwave/issues/1845)) ([b934c39](https://github.com/perminder-klair/subwave/commit/b934c398435d2c530dcc96382c4bcfc4e72a5b13))
* **tools:** audiomuse-import writes genres, not the generated genre column ([#1879](https://github.com/perminder-klair/subwave/issues/1879)) ([eed3613](https://github.com/perminder-klair/subwave/commit/eed3613a9a0f08db0104b49edebbfcf2e4916b94)), closes [#707](https://github.com/perminder-klair/subwave/issues/707)

## [1.21.0](https://github.com/perminder-klair/subwave/compare/v1.20.0...v1.21.0) (2026-10-09)


### Features

* **app:** add an About sheet that shows listeners how to run their own station ([#1849](https://github.com/perminder-klair/subwave/issues/1849)) ([ea3575d](https://github.com/perminder-klair/subwave/commit/ea3575dc8e9adf29cabe69cc4959d1fda893ebdf))
* **app:** show each show's description and its DJ's tagline in the schedule ([#1848](https://github.com/perminder-klair/subwave/issues/1848)) ([#1852](https://github.com/perminder-klair/subwave/issues/1852)) ([df3601a](https://github.com/perminder-klair/subwave/commit/df3601aac5319aec348e643cbdfde2caf9e425bd))
* **app:** unlock private stations with the station password ([#1848](https://github.com/perminder-klair/subwave/issues/1848)) ([#1853](https://github.com/perminder-klair/subwave/issues/1853)) ([2c3fc58](https://github.com/perminder-klair/subwave/commit/2c3fc58e6ad93c9ccdc52bb83e4c80db4df07163))
* **web:** add AXO-1, an isometric hi-fi stack player skin ([#1832](https://github.com/perminder-klair/subwave/issues/1832)) ([4a91212](https://github.com/perminder-klair/subwave/commit/4a912126675b8f0b4e0d3e16f39aed218b186711))
* **web:** add Cipher-3, a rotor cipher machine player skin ([4a91212](https://github.com/perminder-klair/subwave/commit/4a912126675b8f0b4e0d3e16f39aed218b186711))
* **web:** draw DJ Doc's rig, the empty states and admin loading in isometric ([4a91212](https://github.com/perminder-klair/subwave/commit/4a912126675b8f0b4e0d3e16f39aed218b186711))
* **web:** draw Under the Hood and the 404 in isometric ([4a91212](https://github.com/perminder-klair/subwave/commit/4a912126675b8f0b4e0d3e16f39aed218b186711))


### Bug Fixes

* **app:** show the DJ's words when the listener hears them ([#1848](https://github.com/perminder-klair/subwave/issues/1848)) ([#1850](https://github.com/perminder-klair/subwave/issues/1850)) ([4456be0](https://github.com/perminder-klair/subwave/commit/4456be0391cafdec1474916200bbc1722a006f5e))
* **app:** switch to a show's theme on air, and show Played times ([#1848](https://github.com/perminder-klair/subwave/issues/1848)) ([#1851](https://github.com/perminder-klair/subwave/issues/1851)) ([26e9f49](https://github.com/perminder-klair/subwave/commit/26e9f49f439788fba93a0c230b3d523566de5a77))
* **controller:** bound per-client limiter maps and harden the admin lockout ([#1859](https://github.com/perminder-klair/subwave/issues/1859)) ([e3c12ce](https://github.com/perminder-klair/subwave/commit/e3c12ce7df6fef098f348261159629d87fa00e5c))
* **controller:** close backup, request and MCP hardening gaps ([#1866](https://github.com/perminder-klair/subwave/issues/1866)) ([c7c668e](https://github.com/perminder-klair/subwave/commit/c7c668ea813cec54734b582669463c85e0e96f51))
* **controller:** give GET /state and GET /session explicit public projections ([#1858](https://github.com/perminder-klair/subwave/issues/1858)) ([6d98d82](https://github.com/perminder-klair/subwave/commit/6d98d82ae47ac5c3b3b3b980411ec6a3b5b01b41))
* **controller:** harden picker tools, LLM failure handling and star curation ([#1865](https://github.com/perminder-klair/subwave/issues/1865)) ([8a568f1](https://github.com/perminder-klair/subwave/commit/8a568f1df02bb25cb801083a9e541ed9ba4c1391))
* **controller:** harden provider credential, settings file and tune-in URL handling ([#1860](https://github.com/perminder-klair/subwave/issues/1860)) ([d8e6cff](https://github.com/perminder-klair/subwave/commit/d8e6cff3125296c6f6d6b750829242d88571cb43))
* **controller:** harden route reliability for onboarding, webhooks, archives and library maintenance ([#1864](https://github.com/perminder-klair/subwave/issues/1864)) ([b08e4fa](https://github.com/perminder-klair/subwave/commit/b08e4fac67d3e3ee4b73b2da59055755c17d5f88))
* **controller:** harden the daily token budget, request line and Open-Meteo usage ([#1862](https://github.com/perminder-klair/subwave/issues/1862)) ([43b1ed1](https://github.com/perminder-klair/subwave/commit/43b1ed133767213a5cd21e740253642595e68a26))
* **controller:** harden the station-password auth surfaces ([#1857](https://github.com/perminder-klair/subwave/issues/1857)) ([1bc0587](https://github.com/perminder-klair/subwave/commit/1bc05871829b04f30cee4f49e287b8dd1b513d72))
* **controller:** hold imported skill code for review and validate backup/persona imports ([#1863](https://github.com/perminder-klair/subwave/issues/1863)) ([e41265c](https://github.com/perminder-klair/subwave/commit/e41265cfeb13423b57b02278b52e7d0cb5d87f02))
* **controller:** treat listener request text as data on every path ([#1861](https://github.com/perminder-klair/subwave/issues/1861)) ([80e4b47](https://github.com/perminder-klair/subwave/commit/80e4b476f361b7646a43489d00a56adda64d1c0f))
* **docker:** read icecast secrets as data and harden the state root ([#1856](https://github.com/perminder-klair/subwave/issues/1856)) ([12da85e](https://github.com/perminder-klair/subwave/commit/12da85e9e36e879b48dbf129aad115ed86e16c78))
* **web:** slim Cipher and AXO chrome, frame the whole AXO stack on phones, icons over glyphs ([#1843](https://github.com/perminder-klair/subwave/issues/1843)) ([932aede](https://github.com/perminder-klair/subwave/commit/932aede7cfcc92297e4adad8826f87f13d094fae))
* **web:** time the lock-screen DJ swap to what the listener hears, and show Played times ([#1855](https://github.com/perminder-klair/subwave/issues/1855)) ([fc34e8a](https://github.com/perminder-klair/subwave/commit/fc34e8afb467edeb309d3eafa4c5667081e45bbb))


### Documentation

* private-station.md, concepts.md, app/CLAUDE.md, app/README.md. ([2c3fc58](https://github.com/perminder-klair/subwave/commit/2c3fc58e6ad93c9ccdc52bb83e4c80db4df07163))

## [1.20.0](https://github.com/perminder-klair/subwave/compare/v1.19.0...v1.20.0) (2026-10-08)


### Features

* **booth:** carry recent booth turns across a show boundary ([#1690](https://github.com/perminder-klair/subwave/issues/1690)) ([#1808](https://github.com/perminder-klair/subwave/issues/1808)) ([9f7f675](https://github.com/perminder-klair/subwave/commit/9f7f6753a531312fbac35918462701b44f91ca03))
* **controller:** let community catalog skills carry a feed ([#1828](https://github.com/perminder-klair/subwave/issues/1828)) ([d73eee2](https://github.com/perminder-klair/subwave/commit/d73eee262cdec1b5229a2eb45ff95a8d2f438bf4))
* **transitions:** durable seam record in play history, Stats and History ([#1833](https://github.com/perminder-klair/subwave/issues/1833)) ([782936d](https://github.com/perminder-klair/subwave/commit/782936d2aab57aa3f49b55238b6489abc2d05910))


### Bug Fixes

* **controller:** update dependencies and preserve Express 5 compatibility ([#1824](https://github.com/perminder-klair/subwave/issues/1824)) ([9163616](https://github.com/perminder-klair/subwave/commit/9163616bee7b90bc58a95820dda59fd67117b597))
* **debug:** move Failed track fetches card under DJ log ([#1834](https://github.com/perminder-klair/subwave/issues/1834)) ([4f4b47e](https://github.com/perminder-klair/subwave/commit/4f4b47ed4c1be0f5c8f20343425d06e9ba55482b))
* **library:** never prune a library walk's unseen tracks blindly ([#1812](https://github.com/perminder-klair/subwave/issues/1812)) ([b16879e](https://github.com/perminder-klair/subwave/commit/b16879eeec868ea2b83e15887d999e6073c3bde7))
* **liquidsoap:** air SFX stingers at unity gain ([#1689](https://github.com/perminder-klair/subwave/issues/1689)) ([#1807](https://github.com/perminder-klair/subwave/issues/1807)) ([4993932](https://github.com/perminder-klair/subwave/commit/49939323efcea588bdb386340d3512f4984ea89f))
* **skills:** stand a feed skill down when nothing fresh is left ([#1835](https://github.com/perminder-klair/subwave/issues/1835)) ([e21f877](https://github.com/perminder-klair/subwave/commit/e21f8778bd05646568f51b5965fa6078c78bbfee)), closes [#1830](https://github.com/perminder-klair/subwave/issues/1830)
* **stems:** don't treat an unmounted stems share as an empty cache ([#1813](https://github.com/perminder-klair/subwave/issues/1813)) ([bde10fa](https://github.com/perminder-klair/subwave/commit/bde10fa7e0d87941726025c4d1b59ac07017df52))
* **transitions:** jingle seams, loop dropouts, chop level hole and effect-ledger bugs ([#1831](https://github.com/perminder-klair/subwave/issues/1831)) ([398fbd1](https://github.com/perminder-klair/subwave/commit/398fbd102fc02e7f8ade593670f05f57f3c45eb8))


### Performance

* **controller:** remove dead helpers and redundant discovery work ([#1826](https://github.com/perminder-klair/subwave/issues/1826)) ([fbfb3d1](https://github.com/perminder-klair/subwave/commit/fbfb3d1511c47329772edbe8c088b984a346cc8a))
* **stems:** don't re-walk an unchanged stem cache every hour ([#1814](https://github.com/perminder-klair/subwave/issues/1814)) ([ae23984](https://github.com/perminder-klair/subwave/commit/ae23984978d86e6daada8e68b3604beb9e909943))
* **stems:** measure stem dirs in parallel during a cache walk ([#1815](https://github.com/perminder-klair/subwave/issues/1815)) ([224ef59](https://github.com/perminder-klair/subwave/commit/224ef59cf626b5b483b92d28772bbe8ad1f5caa3))


### Documentation

* **liquidsoap:** record v1.18.0 validation results ([#1821](https://github.com/perminder-klair/subwave/issues/1821)) ([182c31b](https://github.com/perminder-klair/subwave/commit/182c31b5d081bb1789ed58ba3afd802b44af3117))


### Refactors

* **analyzer:** pure facet functions behind an unchanged analyze(), proven by a snapshot test ([#1799](https://github.com/perminder-klair/subwave/issues/1799)) ([5e92574](https://github.com/perminder-klair/subwave/commit/5e92574e4474474447d75f6e2a6fe4ed636113c5))

## [1.19.0](https://github.com/perminder-klair/subwave/compare/v1.18.0...v1.19.0) (2026-10-07)


### Features

* **llm:** support hosted OpenAI-compatible services ([#1795](https://github.com/perminder-klair/subwave/issues/1795)) ([1bbbc07](https://github.com/perminder-klair/subwave/commit/1bbbc07fae60f776b47a4881866304863949a2d3))
* **personas:** Musical Leanings: explicit, auditable editorial control ([#1678](https://github.com/perminder-klair/subwave/issues/1678)) ([9190db2](https://github.com/perminder-klair/subwave/commit/9190db27f5105cbb723401bf227e03efc4e94997))
* **shows:** prepare episodes with custom skills ([#1802](https://github.com/perminder-klair/subwave/issues/1802)) ([60ca1a3](https://github.com/perminder-klair/subwave/commit/60ca1a355600a30f0f2d7ae035150c400cb95b18))


### Bug Fixes

* **broadcast:** keep FLAC metadata in Ogg encoder ([#1686](https://github.com/perminder-klair/subwave/issues/1686)) ([45ef433](https://github.com/perminder-klair/subwave/commit/45ef433494dac633c217cc774a4647203dc27f0b))
* **llm-bench:** read the event log in failure reasons, not an empty stdin ([#1794](https://github.com/perminder-klair/subwave/issues/1794)) ([48c6b38](https://github.com/perminder-klair/subwave/commit/48c6b38a2943296e2b0c9d7bd3d159853ffdc092))
* **llm:** never force tools or disable thinking on Claude 5.5-era models ([#1805](https://github.com/perminder-klair/subwave/issues/1805)) ([7f8b875](https://github.com/perminder-klair/subwave/commit/7f8b875b08f22a68ff6db5ec823ae29882790fe6))
* **picker:** bound show lookahead at handoffs ([#1684](https://github.com/perminder-klair/subwave/issues/1684)) ([e11da2b](https://github.com/perminder-klair/subwave/commit/e11da2b47ce5cc96d8454805bec8c16252081b87))
* **session:** don't acknowledge a same-host show change at the 4h session cap ([#1800](https://github.com/perminder-klair/subwave/issues/1800)) ([cc6dca0](https://github.com/perminder-klair/subwave/commit/cc6dca015dbd64b0cb435b7fca1a23c0154e4a1f))
* **session:** keep the programme episode across the 4h session cap ([#1801](https://github.com/perminder-klair/subwave/issues/1801)) ([f511f12](https://github.com/perminder-klair/subwave/commit/f511f1213e2604891b2d7b62d74c325167b70ff3))
* **tts:** keep a station-default slot off the persona's dead cloud provider ([#1793](https://github.com/perminder-klair/subwave/issues/1793)) ([514a007](https://github.com/perminder-klair/subwave/commit/514a0074e0f656429b6319155d03e28816de8b5c))
* **web:** fit mobile settings and keep model picker open ([#1796](https://github.com/perminder-klair/subwave/issues/1796)) ([741608f](https://github.com/perminder-klair/subwave/commit/741608f4203cd1462376ff27cc775791cf6717d8))


### Refactors

* clean up unused code, polling and library reads ([#1804](https://github.com/perminder-klair/subwave/issues/1804)) ([7848fb4](https://github.com/perminder-klair/subwave/commit/7848fb41da56cdb369456adee19d89da44109118))

## [1.18.0](https://github.com/perminder-klair/subwave/compare/v1.17.0...v1.18.0) (2026-10-05)


### Features

* **admin:** show listener countries on the Dash page, and why they're blank if not displayed ([#1747](https://github.com/perminder-klair/subwave/issues/1747)) ([b6e27d2](https://github.com/perminder-klair/subwave/commit/b6e27d20b42f2b7d61c0ca162be11eccf12ebea3))
* **debug:** record failed track fetches ([#1780](https://github.com/perminder-klair/subwave/issues/1780)) ([d5382b1](https://github.com/perminder-klair/subwave/commit/d5382b1073a55868073ab26dfb93fa7a35698e7d))
* **diagnostics:** attribute Navidrome request traffic ([#1784](https://github.com/perminder-klair/subwave/issues/1784)) ([ad21b7b](https://github.com/perminder-klair/subwave/commit/ad21b7b6c71aaa61bcfdd7e4169bc79389896c7a))
* **selection:** optionally exclude tracks over the length limit ([#1781](https://github.com/perminder-klair/subwave/issues/1781)) ([914cc04](https://github.com/perminder-klair/subwave/commit/914cc049ee57d926cf107158cf14ad40c9524bfe))


### Bug Fixes

* **admin:** show the weekday in the compact station clock ([#1757](https://github.com/perminder-klair/subwave/issues/1757)) ([ed45213](https://github.com/perminder-klair/subwave/commit/ed45213ca8a6b51129bc6221065d968954b0acab))
* **broadcast:** backport Liquidsoap unifier path compression ([#1764](https://github.com/perminder-klair/subwave/issues/1764)) ([f61940f](https://github.com/perminder-klair/subwave/commit/f61940f1178381b463267cff57cc78a93396ea95))
* **debug:** share playback failure validation schemas ([#1788](https://github.com/perminder-klair/subwave/issues/1788)) ([d0b553c](https://github.com/perminder-klair/subwave/commit/d0b553c94999ac84d07f4d42ff1d0e05c9394089))
* **handoff:** stop boundary handoffs stalling, airing early or holding the next show ([#1753](https://github.com/perminder-klair/subwave/issues/1753)) ([9ce194a](https://github.com/perminder-klair/subwave/commit/9ce194ae0cc708df212fb7af34b8b4818b06ab9f))
* keep weather out of hourly time checks ([#1765](https://github.com/perminder-klair/subwave/issues/1765)) ([7c8e12e](https://github.com/perminder-klair/subwave/commit/7c8e12e6073796dbf7a9b0e06f9989c6f1e7d12f))
* limit first-play link facts to recent releases ([#1702](https://github.com/perminder-klair/subwave/issues/1702)) ([a479c02](https://github.com/perminder-klair/subwave/commit/a479c021a9572bd47b675db9cfd390602de23441))
* **liquidsoap:** size both cross buffers from the outgoing track's own stamp ([#1774](https://github.com/perminder-klair/subwave/issues/1774)) ([ab2c3e3](https://github.com/perminder-klair/subwave/commit/ab2c3e342b4d1f57670f38ab32ca8c44b815ba67))
* **personas:** cap the voice directive at half the style budget, not all of it ([#1771](https://github.com/perminder-klair/subwave/issues/1771)) ([ecd00df](https://github.com/perminder-klair/subwave/commit/ecd00df72c48a80510c77e2c3329aeed0803bb75))
* **player:** disconnect paused streams and resume live playback ([#1783](https://github.com/perminder-klair/subwave/issues/1783)) ([8d80a28](https://github.com/perminder-klair/subwave/commit/8d80a28c52d4a38c7fd6920ad0a456dc14c5792f))
* **selection:** apply artist spacing to candidate pool picks ([#1782](https://github.com/perminder-klair/subwave/issues/1782)) ([9462cf1](https://github.com/perminder-klair/subwave/commit/9462cf18698537af1cb7334f8c489d1ff1bf86a5))
* **stations:** require an independent Navidrome connection per profile ([#1777](https://github.com/perminder-klair/subwave/issues/1777)) ([1783e2f](https://github.com/perminder-klair/subwave/commit/1783e2fbb099776207d86fac5f1273eb9bc24557))
* **stem-blend:** move the clip-seam cues out by the crossfade overlap ([#1775](https://github.com/perminder-klair/subwave/issues/1775)) ([fac0ddd](https://github.com/perminder-klair/subwave/commit/fac0ddd742c8b023977b20cf809972ad88f5760d))
* **tts:** cover Gemini vocal tags and preserve pause cues ([#1762](https://github.com/perminder-klair/subwave/issues/1762)) ([87de2fa](https://github.com/perminder-klair/subwave/commit/87de2fa19cb0ea122ad168af50f2262133e2fdd2))
* **tts:** discard a stale voice sample when the sample text changes ([#1772](https://github.com/perminder-klair/subwave/issues/1772)) ([90c9069](https://github.com/perminder-klair/subwave/commit/90c90690762b1f50de58ec65f7c57ea0aa08a72b))
* **tts:** let a persona use a voice from the Gemini voice library ([#1761](https://github.com/perminder-klair/subwave/issues/1761)) ([11eb175](https://github.com/perminder-klair/subwave/commit/11eb17536b3566ef90883ca7b8199aab7c836746))
* **tts:** let the station save Gemini as its TTS engine, and light up the card when it is selected ([#1760](https://github.com/perminder-klair/subwave/issues/1760)) ([bb70098](https://github.com/perminder-klair/subwave/commit/bb7009832fc606b4061c619d3c3c4f95258ecd82))
* **upgrade:** migrate legacy Navidrome profile connections ([#1789](https://github.com/perminder-klair/subwave/issues/1789)) ([7deadcc](https://github.com/perminder-klair/subwave/commit/7deadccf0397a34e45b35dbf86fdef8629430562))

## [1.17.0](https://github.com/perminder-klair/subwave/compare/v1.16.0...v1.17.0) (2026-10-04)


### Features

* **admin:** add a live station date/time clock to the admin top bar ([#1722](https://github.com/perminder-klair/subwave/issues/1722)) ([342f8b0](https://github.com/perminder-klair/subwave/commit/342f8b06bf90b28c7cc523f4dc1b099d87afa413))
* **llm:** Gemini safety thresholds that actually reach the wire ([#1721](https://github.com/perminder-klair/subwave/issues/1721)) ([bbad2da](https://github.com/perminder-klair/subwave/commit/bbad2da5c91591d742ceb442448d726e62488dc1))
* **tts:** native Gemini engine + per-persona voiceStyle ([#1718](https://github.com/perminder-klair/subwave/issues/1718)) ([8e34818](https://github.com/perminder-klair/subwave/commit/8e34818745a771cf296ecb82f901856a6e320fc1))


### Bug Fixes

* **auth:** keep web sign-in out of native prompt ([#1750](https://github.com/perminder-klair/subwave/issues/1750)) ([c543f09](https://github.com/perminder-klair/subwave/commit/c543f09419f2ac39d1f53aa81f5b8c9ebf5c2f2f))
* **controller:** recover from Navidrome ID rotation ([#1703](https://github.com/perminder-klair/subwave/issues/1703)) ([bce9fda](https://github.com/perminder-klair/subwave/commit/bce9fdae3a73f000acff2e20909b427ee1a0be11))
* **debug:** aggregate Icecast listeners and clarify mount peaks ([#1709](https://github.com/perminder-klair/subwave/issues/1709)) ([1001451](https://github.com/perminder-klair/subwave/commit/1001451960ace1e372253dcba0089ae5933f0798))
* **debug:** remove stray now-playing.json label from Now playing card ([#1724](https://github.com/perminder-klair/subwave/issues/1724)) ([b6ce672](https://github.com/perminder-klair/subwave/commit/b6ce67236e3c5d55d09db8da7cc5ef81ec629c2d))
* defer automatic playlist refresh while programme is idle ([#1730](https://github.com/perminder-klair/subwave/issues/1730)) ([ab0e2aa](https://github.com/perminder-klair/subwave/commit/ab0e2aa0feb8a5644d81598e2e56a8ac058ba1ca))
* **dj:** use scheduled boundary clocks in handoff prompts ([#1717](https://github.com/perminder-klair/subwave/issues/1717)) ([abb07c9](https://github.com/perminder-klair/subwave/commit/abb07c9bc521634e87dadb69f91b14e699baeb9b))
* **library:** exclude empty moods from tagged views ([#1732](https://github.com/perminder-klair/subwave/issues/1732)) ([7db51da](https://github.com/perminder-klair/subwave/commit/7db51da23940c349148b2d4b5045d2b6c833c5e7))
* **library:** index mood and energy pools and avoid full analysis hydration ([#1727](https://github.com/perminder-klair/subwave/issues/1727)) ([3ef7e5d](https://github.com/perminder-klair/subwave/commit/3ef7e5dcc07b987f79c02703d3177b8f992f688b))
* **llm:** bound provider generations and expose observed request health ([#1728](https://github.com/perminder-klair/subwave/issues/1728)) ([ddc8cdf](https://github.com/perminder-klair/subwave/commit/ddc8cdfe1538536316efbd35b2305b1bd316e87e))
* **llm:** fail over on permanent model failures ([#1737](https://github.com/perminder-klair/subwave/issues/1737)) ([6996843](https://github.com/perminder-klair/subwave/commit/6996843b693f79355422f2b986103f8336944fa0))
* **scheduler:** stagger routine maintenance off hourly boundaries ([#1726](https://github.com/perminder-klair/subwave/issues/1726)) ([643f466](https://github.com/perminder-klair/subwave/commit/643f466cfad9ba51928e4e732483d8e401217b76))
* **settings:** include fadeAtShowEnd in Danger zone's dirty-check keys ([#1712](https://github.com/perminder-klair/subwave/issues/1712)) ([3db8332](https://github.com/perminder-klair/subwave/commit/3db8332453ddab4d187fc926395d5eb3017008d4))
* **show-filter:** flatten OpenSubsonic genre objects in trackGenres ([#1744](https://github.com/perminder-klair/subwave/issues/1744)) ([16e931a](https://github.com/perminder-klair/subwave/commit/16e931ac5d3b0557b443f4904a1d7afcb1672cfe))
* **speech:** strip a speaker label before it reaches TTS ([#1715](https://github.com/perminder-klair/subwave/issues/1715)) ([3ece213](https://github.com/perminder-klair/subwave/commit/3ece213da0cb77bc6ec991dc76c70d769650b0dc))
* **tts:** allow 500 speech corrections and reuse compiled patterns ([#1733](https://github.com/perminder-klair/subwave/issues/1733)) ([0bf0f51](https://github.com/perminder-klair/subwave/commit/0bf0f517f134b8fec841cde02bba303e501c0b73)), closes [#1669](https://github.com/perminder-klair/subwave/issues/1669)
* **tts:** resolve Gemini release blockers ([#1768](https://github.com/perminder-klair/subwave/issues/1768)) ([8590c75](https://github.com/perminder-klair/subwave/commit/8590c75e0f1b8e826c571ec8a7e6b4bbac1a8ed3))
* **tts:** speak years and decades as words ([#1734](https://github.com/perminder-klair/subwave/issues/1734)) ([186137f](https://github.com/perminder-klair/subwave/commit/186137fc98a66ad2964f489a7a347ef5c4fa4db8))
* **web:** box the dashboard's show/hide IPs toggle like other admin buttons ([#1751](https://github.com/perminder-klair/subwave/issues/1751)) ([f219549](https://github.com/perminder-klair/subwave/commit/f219549237ce62b4ab9700631828fc1f0fb8eac0))
* **web:** tighten admin clock and dashboard controls ([#1748](https://github.com/perminder-klair/subwave/issues/1748)) ([e140ad2](https://github.com/perminder-klair/subwave/commit/e140ad24ee26bfde2fa7260a914894421b5ee6a8))

## [1.16.0](https://github.com/perminder-klair/subwave/compare/v1.15.0...v1.16.0) (2026-09-14)


### Features

* **controller:** make the DJ anti-repeat recap configurable in settings ([#1667](https://github.com/perminder-klair/subwave/issues/1667)) ([d48be93](https://github.com/perminder-klair/subwave/commit/d48be931c8683819062e1189579010436fe65ce2))
* **library:** preserve data across Navidrome 0.64 ID migration ([#1255](https://github.com/perminder-klair/subwave/issues/1255)) ([c7da09c](https://github.com/perminder-klair/subwave/commit/c7da09c13d9df26dd22b04e72a82524574c51a02))
* **tts:** apply speech rate to remote audio ([#1677](https://github.com/perminder-klair/subwave/issues/1677)) ([a237645](https://github.com/perminder-klair/subwave/commit/a2376455c398b2e8da80e97675743e93ba83312a))


### Bug Fixes

* **analyzer:** recover audio from byte-capped FLAC ([#1674](https://github.com/perminder-klair/subwave/issues/1674)) ([4e73b0d](https://github.com/perminder-klair/subwave/commit/4e73b0d9bb8036fcd8a201caf53e94c83f01db6d))
* **broadcast:** refresh active show host and discard stale speech ([#1675](https://github.com/perminder-klair/subwave/issues/1675)) ([040dbc0](https://github.com/perminder-klair/subwave/commit/040dbc0fdb11ecbb4617d51b2276994b39c9de61))
* **controller:** hold API readiness until startup recovery completes ([#1679](https://github.com/perminder-klair/subwave/issues/1679)) ([1103567](https://github.com/perminder-klair/subwave/commit/110356733cf35d51e65fc391cdaa052455545964))
* **library:** serialize state writes during ID migration ([#1682](https://github.com/perminder-klair/subwave/issues/1682)) ([4aba4b4](https://github.com/perminder-klair/subwave/commit/4aba4b468732c45254660c673f8b166976a20f97))
* offer timely boundary handoffs ([#1665](https://github.com/perminder-klair/subwave/issues/1665)) ([d153473](https://github.com/perminder-klair/subwave/commit/d15347334c5a23ff41d50f8d3e5b6c2decd4d731))
* **picker:** anchor pool fallback on the queued predecessor ([#1676](https://github.com/perminder-klair/subwave/issues/1676)) ([a402fc5](https://github.com/perminder-klair/subwave/commit/a402fc549d33b305eff7e6d1b86423c433f8315b))
* **settings:** let shows ride in a settings patch ([#1661](https://github.com/perminder-klair/subwave/issues/1661)) ([51dc6de](https://github.com/perminder-klair/subwave/commit/51dc6ded259c268209ab25a666558e9b954f7a7c))

## [1.15.0](https://github.com/perminder-klair/subwave/compare/v1.14.0...v1.15.0) (2026-09-10)


### Features

* **broadcast:** pause-and-talk breaks for long DJ segments ([#551](https://github.com/perminder-klair/subwave/issues/551)) ([0e9c3c6](https://github.com/perminder-klair/subwave/commit/0e9c3c6275556505eb74fe65458682a1d1c13981))
* make DJ links safer and more natural ([65c8202](https://github.com/perminder-klair/subwave/commit/65c8202a4e2a914e9a16f344714fa8a971e2c67b))
* **schedule:** drag and drop shows within day's schedule ([#1642](https://github.com/perminder-klair/subwave/issues/1642)) ([ddcb77f](https://github.com/perminder-klair/subwave/commit/ddcb77fa0e4ec33e0e583d781dcf69320a987367))


### Bug Fixes

* **analyzer:** default ANALYZE_URL to the compose sidecar ([#1636](https://github.com/perminder-klair/subwave/issues/1636)) ([b2d8cdb](https://github.com/perminder-klair/subwave/commit/b2d8cdb8b21cc76e3605717b01907737e1f1465a))
* **analyzer:** degrade gracefully when beat tracking fails ([#1653](https://github.com/perminder-klair/subwave/issues/1653)) ([72e0133](https://github.com/perminder-klair/subwave/commit/72e013332936de93150adee46ef010d29592fd01))
* **broadcast:** harden pause-talk delivery ([b8306d8](https://github.com/perminder-klair/subwave/commit/b8306d8502ffc02f2109bbcea05fb92eb0250298))
* **broadcast:** make pause speech recovery idempotent ([de716e6](https://github.com/perminder-klair/subwave/commit/de716e6ebb24f29b1f4f5e5a6f57b57dccfeef71))
* **controller:** clarify pair-drain transition ownership ([#1652](https://github.com/perminder-klair/subwave/issues/1652)) ([3a50d15](https://github.com/perminder-klair/subwave/commit/3a50d152d49e44b24df8c394a1e233dc3e573c7a))
* **dj:** close link safety gaps ([#1656](https://github.com/perminder-klair/subwave/issues/1656)) ([7c9103b](https://github.com/perminder-klair/subwave/commit/7c9103b55ae6c480aa895af70c2e915af7f4cfc3))
* **dj:** harden verified link pipeline ([4d6d363](https://github.com/perminder-klair/subwave/commit/4d6d3639a1d93041f4e07bffed6d604ea6a6d3d2))
* **dj:** make boundary handoffs lifecycle-safe ([e71cbbb](https://github.com/perminder-klair/subwave/commit/e71cbbbe51aaa8ae2b75d992b16149c14e0cb389))
* **library:** survive a stale Navidrome socket instead of failing the count ([#1640](https://github.com/perminder-klair/subwave/issues/1640)) ([7c74ce7](https://github.com/perminder-klair/subwave/commit/7c74ce733c7785236e9238e52914b1a76457e159))
* **settings:** return saved talk placement ([7b42e75](https://github.com/perminder-klair/subwave/commit/7b42e75dacd6642da3f9646ab58d5c10e7e81461))
* **settings:** return saved talk placement ([bf9a6ab](https://github.com/perminder-klair/subwave/commit/bf9a6abd7a21317501c70382e13f2edf61041ac8))
* **settings:** return saved talk placement ([a7b79af](https://github.com/perminder-klair/subwave/commit/a7b79af61e8993c7944534b306366e7de4183021))
* **settings:** return saved talk placement ([6e4b243](https://github.com/perminder-klair/subwave/commit/6e4b2438d09d5ae7a65f719d22b208c1c0f85fbe))


### Documentation

* **analyzer:** correct engine recovery guidance ([675c7d3](https://github.com/perminder-klair/subwave/commit/675c7d3f497a94726ea1e9c4e2b3678d8e13fd86))

## [1.14.0](https://github.com/perminder-klair/subwave/compare/v1.13.0...v1.14.0) (2026-09-09)


### Features

* **broadcast:** let the talk planner see the jingle rotate ([#1619](https://github.com/perminder-klair/subwave/issues/1619)) ([#1624](https://github.com/perminder-klair/subwave/issues/1624)) ([39db130](https://github.com/perminder-klair/subwave/commit/39db1309113fbf6160800fd8ca5208a86ec88a54))
* **broadcast:** vocal-aware timing for scheduled segments ([#1622](https://github.com/perminder-klair/subwave/issues/1622)) ([#1629](https://github.com/perminder-klair/subwave/issues/1629)) ([2ed7ad1](https://github.com/perminder-klair/subwave/commit/2ed7ad1e63071faf01e7caf29021923ed7453dec))
* **dj:** queue a whole album, or an artist block, in one press ([#1622](https://github.com/perminder-klair/subwave/issues/1622)) ([#1632](https://github.com/perminder-klair/subwave/issues/1632)) ([dbcf8a0](https://github.com/perminder-klair/subwave/commit/dbcf8a0a6fc9a95f1d8c891ec946decf071c769b))
* **dj:** vary the hourly time check's wording, not its reading ([#1602](https://github.com/perminder-klair/subwave/issues/1602)) ([#1607](https://github.com/perminder-klair/subwave/issues/1607)) ([e0879be](https://github.com/perminder-klair/subwave/commit/e0879bed9e4de8e51394452958b401986f0d1f77))
* **library:** warn when a scene merge retires a genre a filter still names ([#1609](https://github.com/perminder-klair/subwave/issues/1609)) ([afdaed9](https://github.com/perminder-klair/subwave/commit/afdaed9ebd95134d4189c335eb936625868cadd3))
* **personas:** export and import a persona as a single zip bundle ([#1620](https://github.com/perminder-klair/subwave/issues/1620)) ([#1628](https://github.com/perminder-klair/subwave/issues/1628)) ([0a077e6](https://github.com/perminder-klair/subwave/commit/0a077e667470f043834a4cc6bc424b1b6519d7c6))
* **shows:** play the whole anchor playlist before repeating ([#1612](https://github.com/perminder-klair/subwave/issues/1612)) ([#1615](https://github.com/perminder-klair/subwave/issues/1615)) ([725db3b](https://github.com/perminder-klair/subwave/commit/725db3b603f588835eba97ac3b0de1d7e7c92f89))
* **shows:** takeover option that ends when the schedule would have changed ([#1601](https://github.com/perminder-klair/subwave/issues/1601)) ([#1610](https://github.com/perminder-klair/subwave/issues/1610)) ([442fe08](https://github.com/perminder-klair/subwave/commit/442fe0857ea87b125537193ba74ec52414b32a6b))
* **skills:** make feed: work on any skill, not just news ([#1616](https://github.com/perminder-klair/subwave/issues/1616)) ([#1625](https://github.com/perminder-klair/subwave/issues/1625)) ([dd46fcc](https://github.com/perminder-klair/subwave/commit/dd46fcc1a6558dd9c25d173f1b7192fa87353621))
* **stems:** rank the stem scan and sweep by what a seam can use ([#1622](https://github.com/perminder-klair/subwave/issues/1622)) ([#1630](https://github.com/perminder-klair/subwave/issues/1630)) ([f8339d1](https://github.com/perminder-klair/subwave/commit/f8339d177507abb88565e979c2e74bead0de71ed))
* **web:** add a custom era range to the show editor ([#1599](https://github.com/perminder-klair/subwave/issues/1599)) ([#1605](https://github.com/perminder-klair/subwave/issues/1605)) ([47651af](https://github.com/perminder-klair/subwave/commit/47651af129f7f09628faf13f1f37473750c2dc45))
* **web:** expand a clamped show topic, and open the DJ behind the name ([#1621](https://github.com/perminder-klair/subwave/issues/1621)) ([#1626](https://github.com/perminder-klair/subwave/issues/1626)) ([2d82b8c](https://github.com/perminder-klair/subwave/commit/2d82b8c7e00868792e580692d808afe24f2214e1))
* **web:** heart and never-play on play-history rows ([#1600](https://github.com/perminder-klair/subwave/issues/1600)) ([#1604](https://github.com/perminder-klair/subwave/issues/1604)) ([1c546aa](https://github.com/perminder-klair/subwave/commit/1c546aa32fef588140b37db52efa20a8c089cef3))


### Bug Fixes

* **blocklist:** an artist block reaches the tracks they only guest on ([#1603](https://github.com/perminder-klair/subwave/issues/1603)) ([#1608](https://github.com/perminder-klair/subwave/issues/1608)) ([9aa1de8](https://github.com/perminder-klair/subwave/commit/9aa1de83d7f2148c2359d9e541690e080c518795))
* **blocklist:** one name fold across both id tiers ([#1611](https://github.com/perminder-klair/subwave/issues/1611)) ([#1627](https://github.com/perminder-klair/subwave/issues/1627)) ([5b1f2c7](https://github.com/perminder-klair/subwave/commit/5b1f2c7262e7df42413d5c55833707f2c40ee854))
* **broadcast:** booth-log a listener request the crossfade will swallow ([#1594](https://github.com/perminder-klair/subwave/issues/1594)) ([cfaceaf](https://github.com/perminder-klair/subwave/commit/cfaceafb1eeea856d7f590b77497df9169f65226))
* **broadcast:** record what the icecast render trusted, and say so in the dash ([#1613](https://github.com/perminder-klair/subwave/issues/1613)) ([#1614](https://github.com/perminder-klair/subwave/issues/1614)) ([f1f95e3](https://github.com/perminder-klair/subwave/commit/f1f95e37ab0cb4cd48ab47877afdb8e987f210b4))
* **llm:** let an openai-compatible gateway be sent custom headers ([#1618](https://github.com/perminder-klair/subwave/issues/1618)) ([#1623](https://github.com/perminder-klair/subwave/issues/1623)) ([37a7160](https://github.com/perminder-klair/subwave/commit/37a716065f67f57161b7a165ac6f1ed5f49e6406))
* **requests:** stop operator queue presses shutting the listener request line ([#1622](https://github.com/perminder-klair/subwave/issues/1622)) ([#1631](https://github.com/perminder-klair/subwave/issues/1631)) ([77052f6](https://github.com/perminder-klair/subwave/commit/77052f6a873a4b23253b224256451b30906db592))
* **web:** hide alpha DJ Brain settings behind runtime flag ([#1648](https://github.com/perminder-klair/subwave/issues/1648)) ([39b195b](https://github.com/perminder-klair/subwave/commit/39b195bf98f06e04d4c3ddf5b53814cb69b8a933))

## [1.13.0](https://github.com/perminder-klair/subwave/compare/v1.12.0...v1.13.0) (2026-09-06)


### Features

* **analyzer:** ANALYZER_REPLICAS=0 turns the local analyzer container off ([#1586](https://github.com/perminder-klair/subwave/issues/1586)) ([97f72b4](https://github.com/perminder-klair/subwave/commit/97f72b4b9f1711ac214184079e4dc5bbe57f5f95))
* **api:** expose CLAP sounds-like search over HTTP and MCP ([#1575](https://github.com/perminder-klair/subwave/issues/1575)) ([#1578](https://github.com/perminder-klair/subwave/issues/1578)) ([048cdb0](https://github.com/perminder-klair/subwave/commit/048cdb0fc18beba33a6acc152c59990adad8686f))
* **backup:** scheduled, rotating backups ([#1570](https://github.com/perminder-klair/subwave/issues/1570)) ([#1585](https://github.com/perminder-klair/subwave/issues/1585)) ([9d56bec](https://github.com/perminder-klair/subwave/commit/9d56beca484ad26786da1fcb9f2910f7044fd523))
* **broadcast:** "talk only between tracks" scheduling constraint ([#1485](https://github.com/perminder-klair/subwave/issues/1485) FR 5b) ([#1562](https://github.com/perminder-klair/subwave/issues/1562)) ([510ab49](https://github.com/perminder-klair/subwave/commit/510ab496d45fabf30090c13bd79c133b8df4ebd1))
* **broadcast:** configurable show handover timing and ordering ([#1576](https://github.com/perminder-klair/subwave/issues/1576)) ([#1581](https://github.com/perminder-klair/subwave/issues/1581)) ([a859e2d](https://github.com/perminder-klair/subwave/commit/a859e2d3ae78e3ea6005f1365f0fe6d9d45747c7))
* **broadcast:** expose the two duck depths as settings ([#1485](https://github.com/perminder-klair/subwave/issues/1485) FR 6) ([#1560](https://github.com/perminder-klair/subwave/issues/1560)) ([971b997](https://github.com/perminder-klair/subwave/commit/971b99794d9940864394de5ca5b89538aba6a389))
* **broadcast:** fade a long track out at a show boundary ([#1574](https://github.com/perminder-klair/subwave/issues/1574)) ([#1583](https://github.com/perminder-klair/subwave/issues/1583)) ([2a31319](https://github.com/perminder-klair/subwave/commit/2a3131975826fd1eb87716545d4756f0a2c33898))
* exportable LLM call log + GeoIP fallback for listener country ([#1485](https://github.com/perminder-klair/subwave/issues/1485) FR 15) ([#1561](https://github.com/perminder-klair/subwave/issues/1561)) ([12a9f2a](https://github.com/perminder-klair/subwave/commit/12a9f2a6dc97889e9a517817e6c8610c2b8faec6))
* **library:** consolidate the scene vocabulary after a tagging pass ([#1580](https://github.com/perminder-klair/subwave/issues/1580)) ([1489a83](https://github.com/perminder-klair/subwave/commit/1489a83bf4943bcadc8a45d86f9f5b7b30c7192f))
* one-field DJ Brain setup, wizard preset, and native cloud speed ([#1564](https://github.com/perminder-klair/subwave/issues/1564)) ([f120da1](https://github.com/perminder-klair/subwave/commit/f120da13672021482a44e7d0d3290a7ca2423acc))
* **picker:** album-level cooldown at the point of choice ([#1485](https://github.com/perminder-klair/subwave/issues/1485) FR 3) ([#1563](https://github.com/perminder-klair/subwave/issues/1563)) ([f5d92e1](https://github.com/perminder-klair/subwave/commit/f5d92e1a1800fbd6c03da53accd4ef5aaf664186))
* **picker:** minimum track length filter, per show and station-wide ([#1573](https://github.com/perminder-klair/subwave/issues/1573)) ([#1582](https://github.com/perminder-klair/subwave/issues/1582)) ([daf1256](https://github.com/perminder-klair/subwave/commit/daf1256f8778342ab4b531d3e705bec9f6277cf8))
* **scrobble:** report plays back to Navidrome so lastPlayed drives rotation ([#1559](https://github.com/perminder-klair/subwave/issues/1559)) ([b4a6910](https://github.com/perminder-klair/subwave/commit/b4a6910ee295732d74286c2300f23a38916ff2a4)), closes [#1298](https://github.com/perminder-klair/subwave/issues/1298)
* **search:** allow pinning a SearXNG engines list ([#1557](https://github.com/perminder-klair/subwave/issues/1557)) ([b030345](https://github.com/perminder-klair/subwave/commit/b030345627ea095747822ad3fe26f07525469f10)), closes [#1353](https://github.com/perminder-klair/subwave/issues/1353)
* **tts-heavy:** release idle TTS models instead of pinning ~4GB forever ([#1579](https://github.com/perminder-klair/subwave/issues/1579)) ([#1584](https://github.com/perminder-klair/subwave/issues/1584)) ([07c1ea4](https://github.com/perminder-klair/subwave/commit/07c1ea460d4c20b2cc66b8d548bcfcec6dee1a69))
* **tts:** persona engine can inherit the station default ([#1566](https://github.com/perminder-klair/subwave/issues/1566)) ([f141ae1](https://github.com/perminder-klair/subwave/commit/f141ae11375270cc6c09a70104be1eae2a568241))


### Bug Fixes

* cache a missing analyzer backend, forward CHATTERBOX_REFERENCE_WAV ([#1591](https://github.com/perminder-klair/subwave/issues/1591)) ([#1592](https://github.com/perminder-klair/subwave/issues/1592)) ([6c39c63](https://github.com/perminder-klair/subwave/commit/6c39c630749a2c8b48ebb03320267f93a88d3ff3))
* **library:** count the library on request, not on every page load ([#1570](https://github.com/perminder-klair/subwave/issues/1570)) ([#1587](https://github.com/perminder-klair/subwave/issues/1587)) ([e0d7baf](https://github.com/perminder-klair/subwave/commit/e0d7bafb4e50bb4771e860d71cfd1a3a81da0a55))
* **scheduler:** rebuild auto.m3u whenever the active show changes ([#1111](https://github.com/perminder-klair/subwave/issues/1111)) ([#1558](https://github.com/perminder-klair/subwave/issues/1558)) ([6e4e7c7](https://github.com/perminder-klair/subwave/commit/6e4e7c78f7e9f2e13324fa311ff614718749b191))
* **tts:** add a Slovak row to the voice preview table ([#1108](https://github.com/perminder-klair/subwave/issues/1108)) ([#1556](https://github.com/perminder-klair/subwave/issues/1556)) ([05ff108](https://github.com/perminder-klair/subwave/commit/05ff1081ddbd0b94713d36cb0a810beee89f081d))


### Documentation

* cross-reference open Discord suggestion threads against GitHub ([#1572](https://github.com/perminder-klair/subwave/issues/1572)) ([8b735e9](https://github.com/perminder-klair/subwave/commit/8b735e9a0dc28d49113e2296c069a1d2856f2b10))
* remove stale planning and draft docs ([#1588](https://github.com/perminder-klair/subwave/issues/1588)) ([49de92b](https://github.com/perminder-klair/subwave/commit/49de92b574a3bd0a1cecdc31900e21c860428669))

## [1.12.0](https://github.com/perminder-klair/subwave/compare/v1.11.0...v1.12.0) (2026-09-05)


### Features

* **analyzer:** add configurable concurrency ([#1544](https://github.com/perminder-klair/subwave/issues/1544)) ([12eb45f](https://github.com/perminder-klair/subwave/commit/12eb45f2da8337e55d40d23b87834c356c4eb7ea))
* **compose:** support relocating the stem cache ([#1523](https://github.com/perminder-klair/subwave/issues/1523)) ([cb646f5](https://github.com/perminder-klair/subwave/commit/cb646f5ab438d32296d5036a9539f8e6c294e8c2))
* **controller:** one arbitrated talk-slot scheduler for every spoken segment ([#1505](https://github.com/perminder-klair/subwave/issues/1505)) ([e2d49d4](https://github.com/perminder-klair/subwave/commit/e2d49d4a2003c046849e7817fb08ee4b06010311)), closes [#1500](https://github.com/perminder-klair/subwave/issues/1500)
* **dj:** announce-only link style — "This is &lt;artist&gt;" / "Next up, &lt;artist&gt;" ([#1497](https://github.com/perminder-klair/subwave/issues/1497)) ([324adf9](https://github.com/perminder-klair/subwave/commit/324adf9e7813041b36f0053301dd243b00e28f63))


### Bug Fixes

* **analyzer:** read ANALYZE_MAX_BYTES through envInt on both sides ([#1552](https://github.com/perminder-klair/subwave/issues/1552)) ([7b318a4](https://github.com/perminder-klair/subwave/commit/7b318a480a3c2a6acae21f24fd7fd46e83f43cdc)), closes [#1549](https://github.com/perminder-klair/subwave/issues/1549)
* **analyzer:** remove the staging file when a capped download fails ([#1547](https://github.com/perminder-klair/subwave/issues/1547)) ([9d04488](https://github.com/perminder-klair/subwave/commit/9d0448827ec9cfff0042fcb8728222d4bbed38f1))
* **beds:** give the bed a real tail before the next song ([#1485](https://github.com/perminder-klair/subwave/issues/1485)) ([#1499](https://github.com/perminder-klair/subwave/issues/1499)) ([452e459](https://github.com/perminder-klair/subwave/commit/452e45934d94e722e9f8fd4971c85a24009b76f5))
* **controller:** bound pending talk slot holds ([#1546](https://github.com/perminder-klair/subwave/issues/1546)) ([55024db](https://github.com/perminder-klair/subwave/commit/55024dbd649d07faf709975fca92851cfaa71cc8))
* **docker:** build the web image on Node 24 to clear the TransformStream race ([#1554](https://github.com/perminder-klair/subwave/issues/1554)) ([0a7e2c4](https://github.com/perminder-klair/subwave/commit/0a7e2c4df950e0a1652329a1a764f623fb825d9c)), closes [#1535](https://github.com/perminder-klair/subwave/issues/1535)
* **mix:** make tempo-derived timing octave-safe ([#1417](https://github.com/perminder-klair/subwave/issues/1417)) ([#1434](https://github.com/perminder-klair/subwave/issues/1434)) ([2f420b0](https://github.com/perminder-klair/subwave/commit/2f420b0f454795be2de7acf12684ba6677d2e3f4))
* **shows:** don't cap artist share of the pool for a strict single-artist playlist ([#1533](https://github.com/perminder-klair/subwave/issues/1533)) ([6799cba](https://github.com/perminder-klair/subwave/commit/6799cba160839d6c915d25e555cf1a2a07359e85))


### Documentation

* document squash merge message cleanup ([#1545](https://github.com/perminder-klair/subwave/issues/1545)) ([1a5988a](https://github.com/perminder-klair/subwave/commit/1a5988a3a3c23fd75677f069ce0f759d34512624))
* **skills:** add a Todoist to-do nudge example skill ([#1504](https://github.com/perminder-klair/subwave/issues/1504)) ([174c347](https://github.com/perminder-klair/subwave/commit/174c347fc2a61aa4aed287b491ce73ade93134f9))
* **skills:** clarify custom feed tool contract ([#1550](https://github.com/perminder-klair/subwave/issues/1550)) ([b527408](https://github.com/perminder-klair/subwave/commit/b52740801532014a9a44cc57cb42e75b5f2a7b7d))


### Refactors

* **tagger:** key prompt_hash off a contract version, not the prompt text ([#1553](https://github.com/perminder-klair/subwave/issues/1553)) ([dd26904](https://github.com/perminder-klair/subwave/commit/dd2690440dba440198603cf8afcb9ca81bea6390)), closes [#1548](https://github.com/perminder-klair/subwave/issues/1548)

## [1.11.0](https://github.com/perminder-klair/subwave/compare/v1.10.0...v1.11.0) (2026-08-26)


### Features

* **admin:** search, group and defer the settings surface ([#1477](https://github.com/perminder-klair/subwave/issues/1477)) ([00b4d97](https://github.com/perminder-klair/subwave/commit/00b4d97d60fea0eb082f034fd844ea1626702982))
* **app:** add first-class station credentials ([#1484](https://github.com/perminder-klair/subwave/issues/1484)) ([83f0607](https://github.com/perminder-klair/subwave/commit/83f0607b65f44f5ba73d6baf70a10ff190fd1809))
* **app:** on-air Live Activity for Lock Screen, Dynamic Island and Apple Watch ([#1489](https://github.com/perminder-klair/subwave/issues/1489)) ([c91df6e](https://github.com/perminder-klair/subwave/commit/c91df6e8d0a35da6eb0cdb32c9fd44da028d09a0))
* **broadcast:** max listeners as a setting, and lead Connect with the stream URL ([#1491](https://github.com/perminder-klair/subwave/issues/1491)) ([7c23528](https://github.com/perminder-klair/subwave/commit/7c235285d418aa6f6b1cb807f7b15cbac709e978))


### Bug Fixes

* **admin:** compact sidebar station switcher ([#1476](https://github.com/perminder-klair/subwave/issues/1476)) ([dea64c8](https://github.com/perminder-klair/subwave/commit/dea64c89c047d3895cae32e64b9ed7cb92043b94))
* **dj:** scope prompt memory to editorial sessions ([#1479](https://github.com/perminder-klair/subwave/issues/1479)) ([#1481](https://github.com/perminder-klair/subwave/issues/1481)) ([d5cbee6](https://github.com/perminder-klair/subwave/commit/d5cbee6655e65b1f46e95e0c02c7fe637a2b37d3))
* **dj:** station ident names the daypart, never the hour ([#1478](https://github.com/perminder-klair/subwave/issues/1478)) ([574f63c](https://github.com/perminder-klair/subwave/commit/574f63ceafeb0095a530e518ac6cb72173b3f496))
* **shows:** let strict playlists cycle ([#1482](https://github.com/perminder-klair/subwave/issues/1482)) ([2b0c704](https://github.com/perminder-klair/subwave/commit/2b0c704aaa73f660f81616bb1d0a38c30196afe7))


### Documentation

* add complete reverse-proxy recipes ([#1483](https://github.com/perminder-klair/subwave/issues/1483)) ([6592b4c](https://github.com/perminder-klair/subwave/commit/6592b4cdeb6cc10526631d7b5a03075ae7b249fb))
* concept explainers, update/rollback procedure, split-port recipe ([#1487](https://github.com/perminder-klair/subwave/issues/1487)) ([d75cc55](https://github.com/perminder-klair/subwave/commit/d75cc55a0704e3a6814c3bf2b3bc4e5fac2a58e1))

## [1.10.0](https://github.com/perminder-klair/subwave/compare/v1.9.0...v1.10.0) (2026-08-25)


### Features

* **admin:** sort, filter and tag the shows and personas lists ([#1469](https://github.com/perminder-klair/subwave/issues/1469)) ([1ec7784](https://github.com/perminder-klair/subwave/commit/1ec7784fb7a39a27da7ca5b8b69a584195a23a79))
* **audio:** trim dead air off track edges ([#1470](https://github.com/perminder-klair/subwave/issues/1470)) ([7c9654f](https://github.com/perminder-klair/subwave/commit/7c9654faaf87bf1977544ada447df7171e3910e9))
* **beds:** front-pad listener request intros ([#1465](https://github.com/perminder-klair/subwave/issues/1465)) ([#1466](https://github.com/perminder-klair/subwave/issues/1466)) ([8a6ee9d](https://github.com/perminder-klair/subwave/commit/8a6ee9d469c6a411df71aab41701a7907766020c))
* **jingles:** air a jingle on demand, at full level and any length ([#1468](https://github.com/perminder-klair/subwave/issues/1468)) ([1d6a426](https://github.com/perminder-klair/subwave/commit/1d6a426f84368aa97faee2ea8f78880286072709))


### Bug Fixes

* **admin:** keep the genre filter after picking a suggestion ([#1463](https://github.com/perminder-klair/subwave/issues/1463)) ([0861856](https://github.com/perminder-klair/subwave/commit/0861856fb437d719cac1286fe4e57b0477ee56af))
* **analyzer:** fall back to URL for remote paths ([#1462](https://github.com/perminder-klair/subwave/issues/1462)) ([0765a09](https://github.com/perminder-klair/subwave/commit/0765a09052a6294215ab87ab6d857175f7165e7c))
* **library:** store album/artist ids so album blocks actually hold ([#1467](https://github.com/perminder-klair/subwave/issues/1467)) ([1cf2bbd](https://github.com/perminder-klair/subwave/commit/1cf2bbd8240d9f4479a6cbfb6a3975edc84acca0))
* **web:** press the platter deck as a 45, not an LP ([#1464](https://github.com/perminder-klair/subwave/issues/1464)) ([54745fe](https://github.com/perminder-klair/subwave/commit/54745fe510f63a158ae337ef76be230b25fce9c3))


### Documentation

* pin agent PR base to develop, track .codex config ([#1471](https://github.com/perminder-klair/subwave/issues/1471)) ([fa1748b](https://github.com/perminder-klair/subwave/commit/fa1748b25d739c9707418ad6a7534ae62632d2d3))


### Refactors

* **web:** extend TanStack Query across admin ([#1459](https://github.com/perminder-klair/subwave/issues/1459)) ([823c4fd](https://github.com/perminder-klair/subwave/commit/823c4fd6bc615069ecfc94651d101381f0d63021))

## [1.9.0](https://github.com/perminder-klair/subwave/compare/v1.8.0...v1.9.0) (2026-08-24)


### Features

* **llm:** allow five-minute agent deadlines ([#1449](https://github.com/perminder-klair/subwave/issues/1449)) ([ad07bc5](https://github.com/perminder-klair/subwave/commit/ad07bc55e7d0f194c12a808b894baa9da8005421))
* **observatory:** carry every genre tag ([#1457](https://github.com/perminder-klair/subwave/issues/1457)) ([7d4c0b9](https://github.com/perminder-klair/subwave/commit/7d4c0b956eb4a43ba9cd869ad6f68acd38f45b04))
* **shows:** add matching-track availability diagnostic ([#1442](https://github.com/perminder-klair/subwave/issues/1442)) ([9e78d52](https://github.com/perminder-klair/subwave/commit/9e78d52a3dbd63869685b4a46bb7e0487fbdf443))


### Bug Fixes

* **admin:** mark queue picks held before mixer handoff ([#1458](https://github.com/perminder-klair/subwave/issues/1458)) ([e69be30](https://github.com/perminder-klair/subwave/commit/e69be30159a659ca6e5c449b6cb1f1c50aa0260c))
* **analyzer:** accelerate CUDA sounds-like backfills ([#1453](https://github.com/perminder-klair/subwave/issues/1453)) ([2e04fff](https://github.com/perminder-klair/subwave/commit/2e04fff77831f3f395c10b308f1e9eeb6e5e7d37))
* **broadcast:** don't start a jingle while a DJ clip is on air ([#1410](https://github.com/perminder-klair/subwave/issues/1410)) ([09b2d73](https://github.com/perminder-klair/subwave/commit/09b2d7328d549113975bf1b964b27bd2f8f08c5f))
* **broadcast:** give banter a window instead of one instant ([#1419](https://github.com/perminder-klair/subwave/issues/1419)) ([#1432](https://github.com/perminder-klair/subwave/issues/1432)) ([c2bc896](https://github.com/perminder-klair/subwave/commit/c2bc89660aaaf8cb1f999b2afac163a6ba05bca5))
* **broadcast:** keep music commitment off the intro-render critical path ([#1414](https://github.com/perminder-klair/subwave/issues/1414)) ([7382e2d](https://github.com/perminder-klair/subwave/commit/7382e2d432b031eee8fa67afe15f92a9ae5b37d6))
* **broadcast:** level-match loop transitions ([#1407](https://github.com/perminder-klair/subwave/issues/1407)) ([4292c5c](https://github.com/perminder-klair/subwave/commit/4292c5cd16e51f95c653d55a5f1ac21493e00347))
* **broadcast:** reject non-audio subhttp bodies and verify pushed picks resolve ([#1415](https://github.com/perminder-klair/subwave/issues/1415)) ([8d3f1db](https://github.com/perminder-klair/subwave/commit/8d3f1dbb91a5b3fd0643f39dc0a8e0f4c46526f1))
* **broadcast:** space artists out on the agent path, and fold name variants ([#1406](https://github.com/perminder-klair/subwave/issues/1406)) ([#1433](https://github.com/perminder-klair/subwave/issues/1433)) ([dcff53b](https://github.com/perminder-klair/subwave/commit/dcff53b180212ba83acaee2726f2a2f04819df09))
* **dj:** keep daypart context aligned ([#1411](https://github.com/perminder-klair/subwave/issues/1411)) ([#1452](https://github.com/perminder-klair/subwave/issues/1452)) ([b4d931b](https://github.com/perminder-klair/subwave/commit/b4d931bdf4cc1b92cc2801711e3569aac1bccdc3))
* **dj:** reach banter and guest exchanges with the station house rules ([#1430](https://github.com/perminder-klair/subwave/issues/1430)) ([11f6abc](https://github.com/perminder-klair/subwave/commit/11f6abcb6ac3674bd97311303fd2daf31e8123a1)), closes [#1420](https://github.com/perminder-klair/subwave/issues/1420)
* **dj:** use spoken forms for mixed-script track names ([#1455](https://github.com/perminder-klair/subwave/issues/1455)) ([d6bdf04](https://github.com/perminder-klair/subwave/commit/d6bdf0437920100311fbebde5ed50d83d393d971))
* **llm:** give the script generators the track's actual feel ([#1444](https://github.com/perminder-klair/subwave/issues/1444)) ([e4f9e7a](https://github.com/perminder-klair/subwave/commit/e4f9e7a902f3c470c168772edb78000a3f02dc10)), closes [#1443](https://github.com/perminder-klair/subwave/issues/1443)
* **llm:** log successful calls with generator metadata ([#1450](https://github.com/perminder-klair/subwave/issues/1450)) ([4bc817e](https://github.com/perminder-klair/subwave/commit/4bc817e1e28a108167316cede280b5d898eba92d))
* **llm:** support newer GPT-5 reasoning floors ([#1447](https://github.com/perminder-klair/subwave/issues/1447)) ([eb73cb3](https://github.com/perminder-klair/subwave/commit/eb73cb3b81b7e6a93e0e7ea0aba7998c0291892d))
* **picker:** stop claiming new artist regardless of play history ([#1456](https://github.com/perminder-klair/subwave/issues/1456)) ([de78e0c](https://github.com/perminder-klair/subwave/commit/de78e0cd46a7c330cc453be686dd0cf178cca967))
* **settings:** expose listener buffer control ([#1451](https://github.com/perminder-klair/subwave/issues/1451)) ([deea2a4](https://github.com/perminder-klair/subwave/commit/deea2a432f05a330fe8fd03c8a252ab6a7c3b4e5))
* **skills:** let a forced skill stand down instead of inventing ([#1412](https://github.com/perminder-klair/subwave/issues/1412)) ([#1416](https://github.com/perminder-klair/subwave/issues/1416)) ([0ddc053](https://github.com/perminder-klair/subwave/commit/0ddc05335cf9734b0516cd102ad9fdb4618a2619))
* **skills:** skip unavailable pool segments before generation ([#1446](https://github.com/perminder-klair/subwave/issues/1446)) ([#1448](https://github.com/perminder-klair/subwave/issues/1448)) ([e7838dd](https://github.com/perminder-klair/subwave/commit/e7838ddb343ee5b6f90b02191e91bc987d9bad76))
* **tts:** use native CJK phonemizers for Kokoro ([#1454](https://github.com/perminder-klair/subwave/issues/1454)) ([b4b0748](https://github.com/perminder-klair/subwave/commit/b4b074876de8e6d54b1802ad64f0ed752cce61b5))
* **web:** realign bound switch and toggle-group fields ([#1403](https://github.com/perminder-klair/subwave/issues/1403)) ([#1413](https://github.com/perminder-klair/subwave/issues/1413)) ([c76701c](https://github.com/perminder-klair/subwave/commit/c76701cfd1d804ef290838fd917d7588174a3c03))
* **web:** remove duplicate skill name label ([#1399](https://github.com/perminder-klair/subwave/issues/1399)) ([c0d8d61](https://github.com/perminder-klair/subwave/commit/c0d8d613a4b29adc659d8ca2bedc0a98163f3841))

## [1.8.0](https://github.com/perminder-klair/subwave/compare/v1.7.0...v1.8.0) (2026-08-12)


### Features

* **broadcast:** stamp DJ speech at air time, not handoff ([#1382](https://github.com/perminder-klair/subwave/issues/1382)) ([#1390](https://github.com/perminder-klair/subwave/issues/1390)) ([735b3fd](https://github.com/perminder-klair/subwave/commit/735b3fd59fc8292b4d8319f78d809f1eabb4b9ac))
* **debug:** merge State dir + DJ voices into one read-only state tree ([#1392](https://github.com/perminder-klair/subwave/issues/1392)) ([9ce8a61](https://github.com/perminder-klair/subwave/commit/9ce8a613ca7bbd25ce639580532a792e395afdcc))
* **dj:** add a station switch to keep the clock off air ([#1324](https://github.com/perminder-klair/subwave/issues/1324)) ([a3bb65e](https://github.com/perminder-klair/subwave/commit/a3bb65ec6c0e9fa4d337670678c2e05d6f195e48))
* show the next queue transition in the admin header once it's armed ([#1372](https://github.com/perminder-klair/subwave/issues/1372)) ([f9897b0](https://github.com/perminder-klair/subwave/commit/f9897b01adf0fc4b557503c5fdef8220f3a72e37))
* **skills:** optional per-skill cron timer ([#1379](https://github.com/perminder-klair/subwave/issues/1379)) ([178ad05](https://github.com/perminder-klair/subwave/commit/178ad053aa4e23cb4bdb24b956d1429b75d5af3f))
* Test corrections button in Moods → Speech tab ([#1350](https://github.com/perminder-klair/subwave/issues/1350)) ([ffd5d94](https://github.com/perminder-klair/subwave/commit/ffd5d945fac1a2c95041a663d696522413024bb7))
* **webhooks:** tell consumers speech is coming, not just that it started ([#1382](https://github.com/perminder-klair/subwave/issues/1382)) ([#1393](https://github.com/perminder-klair/subwave/issues/1393)) ([5746158](https://github.com/perminder-klair/subwave/commit/57461583f5b6a61fd8c72130f71e9f8a02c95a7d))
* **web:** move playlist reorder onto dnd-kit (touch + keyboard) ([#1387](https://github.com/perminder-klair/subwave/issues/1387)) ([5025f20](https://github.com/perminder-klair/subwave/commit/5025f20374aa5439a927e37a08f4a5a52546f69d))
* **web:** sort persona roster by on-air status and name ([#1371](https://github.com/perminder-klair/subwave/issues/1371)) ([f39e6a7](https://github.com/perminder-klair/subwave/commit/f39e6a7d4652da850f27f0c7507e67c21de0b3e3))


### Bug Fixes

* **dj:** say the requester's name on air ([#1384](https://github.com/perminder-klair/subwave/issues/1384)) ([3933236](https://github.com/perminder-klair/subwave/commit/3933236b6de60aad134329c3ab0978011b162ab9))
* **tagging:** calibrate audio moods per label and derive energy for propagated tracks ([#1386](https://github.com/perminder-klair/subwave/issues/1386)) ([319bfc8](https://github.com/perminder-klair/subwave/commit/319bfc8808c6ed2d8304bb04a437dbb2611b9f8d))
* **tts:** cloud fallback targets are engine + provider, on both trigger paths ([#1378](https://github.com/perminder-klair/subwave/issues/1378)) ([544a3fc](https://github.com/perminder-klair/subwave/commit/544a3fca5ab8c8d9b802781c02fafd51cba9f4f6)), closes [#1345](https://github.com/perminder-klair/subwave/issues/1345)
* **web:** confirm a schedule booking, the one board write that said nothing ([#1389](https://github.com/perminder-klair/subwave/issues/1389)) ([46eb5ce](https://github.com/perminder-klair/subwave/commit/46eb5cea46e7b1e199a0458c7d46e873db5b47fc))


### Documentation

* split CLAUDE.md into invariants plus scoped references ([#1395](https://github.com/perminder-klair/subwave/issues/1395)) ([04b537e](https://github.com/perminder-klair/subwave/commit/04b537e63eb045215dbfb91c0953f2310c949663))


### Refactors

* **web:** adopt usehooks-ts for debounce, clipboard, clock and media-query ([#1388](https://github.com/perminder-klair/subwave/issues/1388)) ([bf357ff](https://github.com/perminder-klair/subwave/commit/bf357ffa82b8ab1ba3491bf23e04f73b86cd4855))

## [1.7.0](https://github.com/perminder-klair/subwave/compare/v1.6.0...v1.7.0) (2026-08-11)


### Features

* /settings on the shared zod schema — per-key registry, fieldErrors, 26/42 keys ([#1348](https://github.com/perminder-klair/subwave/issues/1348)) ([#1349](https://github.com/perminder-klair/subwave/issues/1349)) ([d7b50b6](https://github.com/perminder-klair/subwave/commit/d7b50b652654d85b3dced5d6b9ddd5aaf8e0c31e))
* finish the zod form conversion — personas, blocklist, library, and the fieldErrors channel ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([#1358](https://github.com/perminder-klair/subwave/issues/1358)) ([c05be93](https://github.com/perminder-klair/subwave/commit/c05be933d3400803dcc58b13080d63a96487f36f))
* imaging on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([fda0b6b](https://github.com/perminder-klair/subwave/commit/fda0b6b30e8b890fa2894227cf479a39c6f7ff2c))
* onboarding probes on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([0c80bb9](https://github.com/perminder-klair/subwave/commit/0c80bb9c713aa6bf89ee24d636eb684b52edbbe2))
* playlists on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([c1b7f66](https://github.com/perminder-klair/subwave/commit/c1b7f66373cae49c2c47d688681f65bcd14e6600))
* public request boxes on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([48749ca](https://github.com/perminder-klair/subwave/commit/48749cab8430aa246bf613de761ca220ba426e6c))
* schedule on the shared zod form schema + review fixes ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([418323f](https://github.com/perminder-klair/subwave/commit/418323f3851d80dbebc5d44ffdc5674ad0d57b91))
* shows on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([926ac58](https://github.com/perminder-klair/subwave/commit/926ac58dda100aadf0401ed337fd63d9db7d68a4))
* skills on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([5e10746](https://github.com/perminder-klair/subwave/commit/5e10746d1c4cc0b473bdf19429b3bca600ec0122))
* stations on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([5e0484d](https://github.com/perminder-klair/subwave/commit/5e0484d74fd5859c219f2f7da93280e2cdd98038))
* stations, shows, skills, playlists, imaging, onboarding, request boxes + schedule on the shared zod form schema ([#1337](https://github.com/perminder-klair/subwave/issues/1337)) ([fe9e2ba](https://github.com/perminder-klair/subwave/commit/fe9e2ba5428b8c102f9da6d5b1f910827a134296))
* **web:** finish the form migration — react-hook-form across the admin editors ([#1359](https://github.com/perminder-klair/subwave/issues/1359)) ([dd200c7](https://github.com/perminder-klair/subwave/commit/dd200c736b864c393a11bc8199835b58713692e2))


### Bug Fixes

* backup restore no longer deletes the primary/fallback LLM API keys ([#1352](https://github.com/perminder-klair/subwave/issues/1352)) ([b98e300](https://github.com/perminder-klair/subwave/commit/b98e3005ccc8fb345de78b6473f2cd59d96b0f8f)), closes [#1351](https://github.com/perminder-klair/subwave/issues/1351)
* **controller:** stream.bufferSeconds was lost on every restart ([#1364](https://github.com/perminder-klair/subwave/issues/1364)) ([8cfae2a](https://github.com/perminder-klair/subwave/commit/8cfae2aa6b99b69d132ea3ec62083ead034cea86))
* review fixes — lenient path can't drop shows, nulls read as absent, legacy fields migrate everywhere ([2b852ee](https://github.com/perminder-klair/subwave/commit/2b852eed716901c6fddf3c11cf30d8020b4b58f8))
* **web:** appended-row errors, imaging poll coverage, and a contract for the verify harness ([#1360](https://github.com/perminder-klair/subwave/issues/1360)) ([50fdb23](https://github.com/perminder-klair/subwave/commit/50fdb23cbd79371d9c0bdada423e92409d0dad31))


### Documentation

* **docker:** make comments leaner ([#1355](https://github.com/perminder-klair/subwave/issues/1355)) ([c2cb24e](https://github.com/perminder-klair/subwave/commit/c2cb24ef167b80d0dca3f5b5b3c2283ea76e9c7f))
* **liquidsoap:** trim radio.liq comments and fix stale figures ([#1356](https://github.com/perminder-klair/subwave/issues/1356)) ([994befb](https://github.com/perminder-klair/subwave/commit/994befbbcd574db22cecb0f68184fe1f55dff232))


### Refactors

* **cli:** trim comments to load-bearing rationale + add README ([#1357](https://github.com/perminder-klair/subwave/issues/1357)) ([a864730](https://github.com/perminder-klair/subwave/commit/a864730636cb305485247e76dfd2b8bd4b0fb9ed))
* **web:** move the library page onto TanStack Query ([#1363](https://github.com/perminder-klair/subwave/issues/1363)) ([31b6f59](https://github.com/perminder-klair/subwave/commit/31b6f595f23789f9c6d98f741449416af758b307))
* **web:** split LibraryPanel into per-tab components ([#1361](https://github.com/perminder-klair/subwave/issues/1361)) ([bf3a465](https://github.com/perminder-klair/subwave/commit/bf3a465c770004aa51e4bb099a67224233bd241c))

## [1.6.0](https://github.com/perminder-klair/subwave/compare/v1.5.0...v1.6.0) (2026-08-06)


### Features

* library exploration — airing memory, unfenced wide sources, scaled recency (fixes the repeated-songs bubble) ([#1339](https://github.com/perminder-klair/subwave/issues/1339)) ([2d73550](https://github.com/perminder-klair/subwave/commit/2d73550568c30dd39baea79b77b87a571fda376a))
* zod validation + shadcn form foundation (webhooks slice) ([#1323](https://github.com/perminder-klair/subwave/issues/1323)) ([80cada8](https://github.com/perminder-klair/subwave/commit/80cada85e4818436d37d9c06b4cfcb488c27021c))


### Bug Fixes

* **web:** stop admin scroll areas chaining to the page and popping their scrollbar ([#1341](https://github.com/perminder-klair/subwave/issues/1341)) ([eaaadd2](https://github.com/perminder-klair/subwave/commit/eaaadd2f96398fed2be25a6a702276b217e9c9a2))

## [1.5.0](https://github.com/perminder-klair/subwave/compare/v1.4.0...v1.5.0) (2026-08-05)


### Features

* **music:** blocklist rules — seasonal windows, tag/genre blocks, show scoping ([#1300](https://github.com/perminder-klair/subwave/issues/1300) FR 1) ([#1332](https://github.com/perminder-klair/subwave/issues/1332)) ([4ac6fba](https://github.com/perminder-klair/subwave/commit/4ac6fba7e02f247931ce249ac0d9b1c2043fbfea))
* **shows:** steer a show toward instrumental or vocal tracks ([#1300](https://github.com/perminder-klair/subwave/issues/1300) FR 13) ([#1313](https://github.com/perminder-klair/subwave/issues/1313)) ([6b2924e](https://github.com/perminder-klair/subwave/commit/6b2924eccab071faed017cb8439b861ce0f06644))
* **tts:** extra generation parameters for openai-compatible TTS ([#1317](https://github.com/perminder-klair/subwave/issues/1317)) ([#1321](https://github.com/perminder-klair/subwave/issues/1321)) ([5ca2d08](https://github.com/perminder-klair/subwave/commit/5ca2d08883aa4d794cd9ef67cebc037ba160859f))
* **web:** per-platform setup pages for macOS, Windows and Linux ([#1309](https://github.com/perminder-klair/subwave/issues/1309)) ([391432d](https://github.com/perminder-klair/subwave/commit/391432d7223cb289fd98b0c0db0f7e665a684234))
* **web:** sort /apps directory latest-first by submitted date ([#1320](https://github.com/perminder-klair/subwave/issues/1320)) ([ebd326d](https://github.com/perminder-klair/subwave/commit/ebd326d4dd232bd3bb3364b3508892617b3c054a))


### Bug Fixes

* **admin:** let a show drop a playlist anchor Navidrome no longer has ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 2) ([#1310](https://github.com/perminder-klair/subwave/issues/1310)) ([bd74e44](https://github.com/perminder-klair/subwave/commit/bd74e4467b6bbc3e6f73285d4728d925980d2a2b))
* **admin:** say which level decided the theme on screen ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 12) ([#1312](https://github.com/perminder-klair/subwave/issues/1312)) ([ff83651](https://github.com/perminder-klair/subwave/commit/ff83651c02fd61aa43489cbb79dfff91e805ae5d))
* **aio:** say that ANALYZER_HEAVY does nothing on the all-in-one image ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 9) ([#1311](https://github.com/perminder-klair/subwave/issues/1311)) ([98d53f0](https://github.com/perminder-klair/subwave/commit/98d53f05a5e8308694035691dbe2b85c8ededa35))
* **analyze:** stop the re-analysis loop, and name what failed ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bugs 3 + 16a) ([#1315](https://github.com/perminder-klair/subwave/issues/1315)) ([fd988ca](https://github.com/perminder-klair/subwave/commit/fd988ca3f47fd63717f2a441b896368a2d0a8802))
* **broadcast:** don't abort the boot over a state path that can't be chmod'd ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 10) ([#1330](https://github.com/perminder-klair/subwave/issues/1330)) ([c8d9d67](https://github.com/perminder-klair/subwave/commit/c8d9d67ece347bdb0c88104fd3d1579a7df14229))
* **broadcast:** stop pick-attached links speaking a clock they miss ([#1314](https://github.com/perminder-klair/subwave/issues/1314)) ([#1319](https://github.com/perminder-klair/subwave/issues/1319)) ([9a20bd9](https://github.com/perminder-klair/subwave/commit/9a20bd92b52783d12f0370aa5e4fc97c0f7b8cca))
* **broadcast:** stop the station looping jingles when the music source starves ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 7) ([#1328](https://github.com/perminder-klair/subwave/issues/1328)) ([ee0a61f](https://github.com/perminder-klair/subwave/commit/ee0a61febd96adc5f2f7af3b7b567c116352c248))
* **controller:** ground programme beats so a feature can't cue a track that isn't airing ([#1318](https://github.com/perminder-klair/subwave/issues/1318)) ([10a1cbb](https://github.com/perminder-klair/subwave/commit/10a1cbb7086523b1ee5fc01d667a80d6dc334a15)), closes [#1301](https://github.com/perminder-klair/subwave/issues/1301)
* **llm:** keep the configured repeat_penalty across a controller restart ([#1327](https://github.com/perminder-klair/subwave/issues/1327)) ([#1329](https://github.com/perminder-klair/subwave/issues/1329)) ([f8c31a9](https://github.com/perminder-klair/subwave/commit/f8c31a949d602c044e9d906ac3449449ce5ac931))
* **player:** only upgrade to Opus when the station serves that mount ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 5) ([#1303](https://github.com/perminder-klair/subwave/issues/1303)) ([9084ecf](https://github.com/perminder-klair/subwave/commit/9084ecfd3ee611bb51a2700defc28627e0a49c9b))
* **queue:** commit the queued pick before an operator skip ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 6) ([#1322](https://github.com/perminder-klair/subwave/issues/1322)) ([6ec6e8a](https://github.com/perminder-klair/subwave/commit/6ec6e8ad5666d816879cfb36c09d407bbf617e2f))
* **skills:** let a skill declare its own settings fields ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 11) ([#1302](https://github.com/perminder-klair/subwave/issues/1302)) ([a33e875](https://github.com/perminder-klair/subwave/commit/a33e8754d0802aa19feb4860b07850106cdb2d6e))
* **themes:** raise contrast in the Flare theme ([#1326](https://github.com/perminder-klair/subwave/issues/1326)) ([cc4b640](https://github.com/perminder-klair/subwave/commit/cc4b640d7e7fcb7dfc385881511d601185d9f8c5))
* **web:** correct wrong copy and de-slop landing, setup, manual and admin ([#1325](https://github.com/perminder-klair/subwave/issues/1325)) ([b97cb4a](https://github.com/perminder-klair/subwave/commit/b97cb4a4cd5a388574e9101d8f9d188a29ce1aae))


### Performance

* **admin:** cache the Liquidsoap on-air status ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 16b) ([#1304](https://github.com/perminder-klair/subwave/issues/1304)) ([ceebb20](https://github.com/perminder-klair/subwave/commit/ceebb20135c4a999a9d5eef2ad6ef72f6c6b5821))


### Documentation

* **app:** credentials for a basic-auth station, and a 401 that says so ([#1300](https://github.com/perminder-klair/subwave/issues/1300) bug 8) ([#1306](https://github.com/perminder-klair/subwave/issues/1306)) ([00c75a8](https://github.com/perminder-klair/subwave/commit/00c75a8b32b45cddbea6b0f5b24a003e9048a4af))
* bring-your-own TTS server, and offloading analysis to another box ([#1300](https://github.com/perminder-klair/subwave/issues/1300) FR 7 + FR 12) ([#1305](https://github.com/perminder-klair/subwave/issues/1305)) ([f49c757](https://github.com/perminder-klair/subwave/commit/f49c7570dfecffc93c4b5c75e59d230754c30187))
* **news:** cross-link dispatches, manual pages and site pages; add skin and shows screenshots ([#1299](https://github.com/perminder-klair/subwave/issues/1299)) ([d456cc6](https://github.com/perminder-klair/subwave/commit/d456cc612408555c87e44a599698fb8536ae1aae))

## [1.4.0](https://github.com/perminder-klair/subwave/compare/v1.3.0...v1.4.0) (2026-08-04)


### Features

* **admin:** clearer Cloud TTS provider picker on Settings and Personas ([#1293](https://github.com/perminder-klair/subwave/issues/1293)) ([32611a2](https://github.com/perminder-klair/subwave/commit/32611a2c73539cd45de5e5ebf015287f2adb3810))
* **seo:** point self-hosted installs' shared-page canonicals at getsubwave.com ([#1292](https://github.com/perminder-klair/subwave/issues/1292)) ([4998826](https://github.com/perminder-klair/subwave/commit/4998826ff79db5afbd1681bceee36cf61eb7867c))
* **tts:** operator-configurable fallback voice ([#1288](https://github.com/perminder-klair/subwave/issues/1288)) ([e6015ef](https://github.com/perminder-klair/subwave/commit/e6015ef33e5f8a8b0f636f35e0ebae664e7f3205))
* **web:** community apps directory at /apps ([#1289](https://github.com/perminder-klair/subwave/issues/1289)) ([d345b49](https://github.com/perminder-klair/subwave/commit/d345b4931f482eb20ea22e380641d58b9398a2f2))


### Bug Fixes

* **admin:** cap the dash Listeners table with a scrollbar and sticky header ([#1290](https://github.com/perminder-klair/subwave/issues/1290)) ([385d637](https://github.com/perminder-klair/subwave/commit/385d637adf655ddfc2a8ef0be213eba93375a41e))


### Refactors

* **web:** two-column Appearance modal, drop the light/dark pin ([#1287](https://github.com/perminder-klair/subwave/issues/1287)) ([42d53c7](https://github.com/perminder-klair/subwave/commit/42d53c7c8d223238590e760a3855c3521ab3c746))

## [1.3.0](https://github.com/perminder-klair/subwave/compare/v1.2.0...v1.3.0) (2026-08-03)


### Features

* **library:** never-play indication in the library browser + one-click undo ([#1273](https://github.com/perminder-klair/subwave/issues/1273)) ([13a106d](https://github.com/perminder-klair/subwave/commit/13a106db49d269ccc70f37da283c5bb67f790a42))
* **library:** surface liked tracks in the admin library, with an operator heart ([#1272](https://github.com/perminder-klair/subwave/issues/1272)) ([5448092](https://github.com/perminder-klair/subwave/commit/5448092998099242a3eeb83939ec968cb42959bc))
* **shows:** raise the music filter cap from 6 to 15 values ([#1270](https://github.com/perminder-klair/subwave/issues/1270)) ([499f7f7](https://github.com/perminder-klair/subwave/commit/499f7f72bfe02a8523d252f7a2002cd0e7d671ba))
* **shows:** raise the show topic brief cap to 2000 chars ([#1269](https://github.com/perminder-klair/subwave/issues/1269)) ([b8afca7](https://github.com/perminder-klair/subwave/commit/b8afca73a708bbed9c1ea87d562cd7f8085f467e))
* **tts:** add Fish Audio s2.1-pro cloud provider ([#1248](https://github.com/perminder-klair/subwave/issues/1248)) ([f9b7abb](https://github.com/perminder-klair/subwave/commit/f9b7abb99285c4d541679481692e8550c703d3ff))
* **voices:** import voice clones through the admin UI ([#1274](https://github.com/perminder-klair/subwave/issues/1274)) ([aed4daf](https://github.com/perminder-klair/subwave/commit/aed4dafad3fe84c6e2aa13cb4b25ef9b59a2afe0))
* **webhooks:** include sourceTrackId in track.play payloads ([#1271](https://github.com/perminder-klair/subwave/issues/1271)) ([f2c927c](https://github.com/perminder-klair/subwave/commit/f2c927c4185da84fd74f8fecce892b3a86b89434)), closes [#1250](https://github.com/perminder-klair/subwave/issues/1250)


### Bug Fixes

* **analyzer:** idle worker recycle, cold-embed retry, /health residency ([#1204](https://github.com/perminder-klair/subwave/issues/1204) follow-ups) ([#1264](https://github.com/perminder-klair/subwave/issues/1264)) ([c77548f](https://github.com/perminder-klair/subwave/commit/c77548ff16e80b58d215555ec5622eeacb35a6d4))
* **analyzer:** release CLAP + Demucs after idle on CPU hosts ([#1204](https://github.com/perminder-klair/subwave/issues/1204)) ([e6a4b1e](https://github.com/perminder-klair/subwave/commit/e6a4b1ebdb941ab93c9bc8391e852bf5a37ff091))
* **analyzer:** release CLAP + Demucs after idle on CPU hosts ([#1204](https://github.com/perminder-klair/subwave/issues/1204)) ([1c451b9](https://github.com/perminder-klair/subwave/commit/1c451b9ab2013a36695be53ebc61aaf567e3bb2b))
* **analyzer:** sync remaining idle-unload docs; pin the lean-request clock path ([#1204](https://github.com/perminder-klair/subwave/issues/1204)) ([edf2111](https://github.com/perminder-klair/subwave/commit/edf2111d4da152bcab3f1df795cd66b9c9f5c88d))
* **app:** force a fresh stream reload on rapid buffering churn ([3670720](https://github.com/perminder-klair/subwave/commit/367072071b9fe036d452da13a3bbcd288a484cb4))
* **broadcast:** stop a single failed Icecast poll from releasing the idle pause ([#1256](https://github.com/perminder-klair/subwave/issues/1256)) ([#1259](https://github.com/perminder-klair/subwave/issues/1259)) ([69615c6](https://github.com/perminder-klair/subwave/commit/69615c63119ee04aad3739d9687f3608b86cea15))
* **broadcast:** stop a station ident stacking onto a track's own link ([#1258](https://github.com/perminder-klair/subwave/issues/1258)) ([#1260](https://github.com/perminder-klair/subwave/issues/1260)) ([7fa9198](https://github.com/perminder-klair/subwave/commit/7fa91982c9d9afeeba5152c0c9360564a74622e4))
* **broadcast:** stop spoken clocks running ahead of air time ([#1282](https://github.com/perminder-klair/subwave/issues/1282)) ([#1283](https://github.com/perminder-klair/subwave/issues/1283)) ([d7f0db0](https://github.com/perminder-klair/subwave/commit/d7f0db079fd92b615144d154b3c7b501a83f8152))
* **picker:** give similarity real musical signal, not just label text ([#1246](https://github.com/perminder-klair/subwave/issues/1246)) ([#1265](https://github.com/perminder-klair/subwave/issues/1265)) ([954192a](https://github.com/perminder-klair/subwave/commit/954192a819b4f56983dd5192e5b89d904b721ae3))
* **picker:** give the artist guard's re-pick recency memory and lead-artist keys ([#1251](https://github.com/perminder-klair/subwave/issues/1251)) ([#1261](https://github.com/perminder-klair/subwave/issues/1261)) ([305dabd](https://github.com/perminder-klair/subwave/commit/305dabd8f58b347525a80523ad6474197d32ee63))
* **picker:** stop losing the pick when a seed tool comes back empty ([#1247](https://github.com/perminder-klair/subwave/issues/1247)) ([#1262](https://github.com/perminder-klair/subwave/issues/1262)) ([ab04e1d](https://github.com/perminder-klair/subwave/commit/ab04e1d6feb448dbfc96bef90d81de39bffd09eb))
* **prompts:** align coded prompts with the agent harness + trim per-pick token cost ([#1277](https://github.com/perminder-klair/subwave/issues/1277)) ([298ee4a](https://github.com/perminder-klair/subwave/commit/298ee4a8ed718c0ecdf6478158ee8d7c57dbcbf2))
* **settings:** bounded archive retention default (30 days) with keep-forever upgrade guard ([1c53a05](https://github.com/perminder-klair/subwave/commit/1c53a05a92b9664d6c496b71b702e2a81064049d))
* **stems:** enforce the cache budget on ride-along writes and surface sweep shortfalls ([#1263](https://github.com/perminder-klair/subwave/issues/1263)) ([8667c4a](https://github.com/perminder-klair/subwave/commit/8667c4a97ae0c19291e53d87a72c6234475a37dc))
* **web:** stop admin editor sections growing their own scrollbars ([#1267](https://github.com/perminder-klair/subwave/issues/1267)) ([be5c125](https://github.com/perminder-klair/subwave/commit/be5c1252d85c4a571b148b14441e712e2f462aa8))


### Documentation

* correct stale ducking figures and studio-bed facts in CLAUDE.md ([#1281](https://github.com/perminder-klair/subwave/issues/1281)) ([84997f5](https://github.com/perminder-klair/subwave/commit/84997f5e873e8cd48457e47bcc131ab9a0b129be))

## [1.2.0](https://github.com/perminder-klair/subwave/compare/v1.1.1...v1.2.0) (2026-07-29)


### Features

* **admin:** show the booth log newest-first ([#1237](https://github.com/perminder-klair/subwave/issues/1237)) ([438de3d](https://github.com/perminder-klair/subwave/commit/438de3d374ef36a1ae72aeed4ec1650d961a25b7))
* **controller:** harden listener requests against injection raids ([#1233](https://github.com/perminder-klair/subwave/issues/1233)) ([004d442](https://github.com/perminder-klair/subwave/commit/004d442a179642c3a4d5bf3e501589babf526862))


### Bug Fixes

* **broadcast:** keep atomic marker writes atomic and stem clips level-matched ([#1241](https://github.com/perminder-klair/subwave/issues/1241)) ([227aad1](https://github.com/perminder-klair/subwave/commit/227aad1b93d7fb53825f26f0c1f65873ee21c03c))
* security + robustness fixes found by a deepsec scan ([#1235](https://github.com/perminder-klair/subwave/issues/1235)) ([62a9675](https://github.com/perminder-klair/subwave/commit/62a9675fdc2c60a6d05a7516720d39fa003beda2))
* **web:** re-attach media listeners when the &lt;audio&gt; element remounts ([#1234](https://github.com/perminder-klair/subwave/issues/1234)) ([37e8222](https://github.com/perminder-klair/subwave/commit/37e822214f2d8230edba2ff27c0ccb8b96ec5782))
* **web:** stop flipping the title ~20s early for tuned-in listeners ([#1238](https://github.com/perminder-klair/subwave/issues/1238)) ([e541634](https://github.com/perminder-klair/subwave/commit/e5416340023c9d9bec37aded76e57f72d8e4edb8))

## [1.1.1](https://github.com/perminder-klair/subwave/compare/v1.1.0...v1.1.1) (2026-07-27)


### Bug Fixes

* **aio:** copy Node 22 from the official image instead of NodeSource ([#1225](https://github.com/perminder-klair/subwave/issues/1225)) ([4c6a7ea](https://github.com/perminder-klair/subwave/commit/4c6a7eaf772c6e11c1f390232b912c899318dc3a))

## [1.1.0](https://github.com/perminder-klair/subwave/compare/v1.0.0...v1.1.0) (2026-07-27)


### Features

* **admin:** fit the Rundown board, brush the shelf, resize runs by their edges ([#1207](https://github.com/perminder-klair/subwave/issues/1207)) ([6f4dd3e](https://github.com/perminder-klair/subwave/commit/6f4dd3e9fafd1ca4f166a2035a7a3c2d9a0039cb))
* **admin:** move the show takeover from the Rundown to the dash ([#1218](https://github.com/perminder-klair/subwave/issues/1218)) ([8bb249c](https://github.com/perminder-klair/subwave/commit/8bb249c32a2609ebe5f33a2526fb1e8434632b63))
* **api:** expose taglines + guests on public reads, add GET /personas ([#1206](https://github.com/perminder-klair/subwave/issues/1206)) ([ad95246](https://github.com/perminder-klair/subwave/commit/ad952460a7471d4c5a982e955ae26ac74a874cca))
* **web:** drive the SW-9 meter from the real stream spectrum ([#1219](https://github.com/perminder-klair/subwave/issues/1219)) ([49fae79](https://github.com/perminder-klair/subwave/commit/49fae79e836dad65c8aef0891a34468180a0d78f))
* **web:** landing Press Run — every skin and theme on the front page ([#1217](https://github.com/perminder-klair/subwave/issues/1217)) ([e9c9ae1](https://github.com/perminder-klair/subwave/commit/e9c9ae1137bd37231efc02c70c98a86fe15f27df))


### Bug Fixes

* **admin:** give the stem cache budget its own save button ([#1212](https://github.com/perminder-klair/subwave/issues/1212)) ([038e0b5](https://github.com/perminder-klair/subwave/commit/038e0b5c2cc56afa4d9a9d7ea2d509c0f2104198))
* **admin:** wrap the Rundown shelf instead of scrolling it sideways ([#1223](https://github.com/perminder-klair/subwave/issues/1223)) ([612ceea](https://github.com/perminder-klair/subwave/commit/612ceea946c8fb9c0e6a8a290351182c5568ce6f))
* **aio:** stop a symlink cycle on the liquidsoap log path taking the station off air ([#1211](https://github.com/perminder-klair/subwave/issues/1211)) ([798f3f3](https://github.com/perminder-klair/subwave/commit/798f3f3818e5857fc230b2377c904f8dba3cd0d6))
* **broadcast:** show real listener IPs behind a reverse proxy ([#1208](https://github.com/perminder-klair/subwave/issues/1208)) ([455ca6a](https://github.com/perminder-klair/subwave/commit/455ca6a98cbe88208b80371cb446ef9c78fea1f7))
* **handoff:** base the show look-ahead on remaining track time ([#1205](https://github.com/perminder-klair/subwave/issues/1205)) ([976e7b4](https://github.com/perminder-klair/subwave/commit/976e7b468b09a8bd6d0b062cd6574d5e10b65ec9))
* **llm:** count failed calls against the daily token cap ([#1209](https://github.com/perminder-klair/subwave/issues/1209)) ([a855949](https://github.com/perminder-klair/subwave/commit/a85594987623cce69d425a2f039fbe17c4e1f5ca)), closes [#1195](https://github.com/perminder-klair/subwave/issues/1195)
* **tts:** use fr-fr for Kokoro French, espeak-ng has no bare fr ([#1214](https://github.com/perminder-klair/subwave/issues/1214)) ([c9fef94](https://github.com/perminder-klair/subwave/commit/c9fef94acaf369f7aa5f866038cbb314456ad9d8)), closes [#1213](https://github.com/perminder-klair/subwave/issues/1213)
* **web:** keep the landing page from going blank on a station tab swap ([#1216](https://github.com/perminder-klair/subwave/issues/1216)) ([dcbb86f](https://github.com/perminder-klair/subwave/commit/dcbb86f39be8ef7b61dfb5991c8e82bed9d9008e))


### Documentation

* **news:** dispatch for the 1.0.0 release ([#1202](https://github.com/perminder-klair/subwave/issues/1202)) ([2010cba](https://github.com/perminder-klair/subwave/commit/2010cbadd7428654e6ffd4c398a089c4426ad946))
* refresh screenshots, add Schedule and UNIT skin shots ([#1203](https://github.com/perminder-klair/subwave/issues/1203)) ([46b7a47](https://github.com/perminder-klair/subwave/commit/46b7a472330c40c31a4c21e13cbe4555467d7e1f))
* **web:** illustrate the manual and dispatches with screenshots ([#1215](https://github.com/perminder-klair/subwave/issues/1215)) ([719a00b](https://github.com/perminder-klair/subwave/commit/719a00b5968923fb1514ec42366e3922342955cf))

## [1.0.0](https://github.com/perminder-klair/subwave/compare/v0.48.0...v1.0.0) (2026-07-27)


### Features

* **analyze:** backfill the stem cache, and let the budget be edited ([#1193](https://github.com/perminder-klair/subwave/issues/1193)) ([290add9](https://github.com/perminder-klair/subwave/commit/290add9c44597e12147acd97125c3ad53f00e667))
* **docker:** GPU acoustic analysis in the all-in-one image ([#1186](https://github.com/perminder-klair/subwave/issues/1186)) ([#1192](https://github.com/perminder-klair/subwave/issues/1192)) ([017970b](https://github.com/perminder-klair/subwave/commit/017970b05317cba8b525901e9f50eaf1d8952389))
* **web:** replace the Spool skin with Unit SW-9 ([#1197](https://github.com/perminder-klair/subwave/issues/1197)) ([a615e75](https://github.com/perminder-klair/subwave/commit/a615e7559f4d85b597b245f658292ea531b27d4e))


### Bug Fixes

* **debug:** read radio.log from the state root, not the station dir ([#1196](https://github.com/perminder-klair/subwave/issues/1196)) ([949a0d5](https://github.com/perminder-klair/subwave/commit/949a0d5e1a52bd0585d3cb581ce3c3701bcf582c))
* **llm:** collapse a stalled agent loop into a single-turn terminal call ([#1157](https://github.com/perminder-klair/subwave/issues/1157)) ([#1194](https://github.com/perminder-klair/subwave/issues/1194)) ([47ed11e](https://github.com/perminder-klair/subwave/commit/47ed11e0dbf78e9a5aa27c32140af6862e1a251f))
* **picker:** ask the pool before relaxing the back-to-back artist guard ([#1190](https://github.com/perminder-klair/subwave/issues/1190)) ([fc6825b](https://github.com/perminder-klair/subwave/commit/fc6825b43598dc9e9b1518073d821484e2b70c49))
* **tts:** keep speech corrections out of the written line ([#1191](https://github.com/perminder-klair/subwave/issues/1191)) ([6196af3](https://github.com/perminder-klair/subwave/commit/6196af31a4480b1bc06dfc98dd8cf11307168a68))
* **web:** clamp long catalog descriptions on the public showcase pages ([#1189](https://github.com/perminder-klair/subwave/issues/1189)) ([dd8a8a4](https://github.com/perminder-klair/subwave/commit/dd8a8a4f91a2a321348a1dd026acac9228d2ec06))


### Chores

* release 1.0.0 ([82aac22](https://github.com/perminder-klair/subwave/commit/82aac22174ec4cee1295a522e5d9197e03a4d35f))

## [0.48.0](https://github.com/perminder-klair/subwave/compare/v0.47.0...v0.48.0) (2026-07-25)


### Features

* **admin:** move the weekly schedule to a dedicated Rundown page ([#1172](https://github.com/perminder-klair/subwave/issues/1172)) ([f741dd8](https://github.com/perminder-klair/subwave/commit/f741dd8fbd40afdf492bef965123105e36751d21))
* **dj:** add a station-wide voice switch (settings.tts.enabled) ([#1180](https://github.com/perminder-klair/subwave/issues/1180)) ([39eb680](https://github.com/perminder-klair/subwave/commit/39eb680efba598ffd0c75f06a6a4fdd2dc641421))
* **dj:** station house rules that reach both prompt paths ([#1183](https://github.com/perminder-klair/subwave/issues/1183)) ([18f650e](https://github.com/perminder-klair/subwave/commit/18f650e30582fd96503eed2545c2c088794b60f6)), closes [#1182](https://github.com/perminder-klair/subwave/issues/1182)


### Bug Fixes

* **admin:** compact editor footers on mobile ([#1175](https://github.com/perminder-klair/subwave/issues/1175)) ([6fbcfb8](https://github.com/perminder-klair/subwave/commit/6fbcfb8e96192c382ea1ef40c3076b4616bc1313))
* **admin:** make every admin screen work on a phone ([#1174](https://github.com/perminder-klair/subwave/issues/1174)) ([b9caa0a](https://github.com/perminder-klair/subwave/commit/b9caa0a3ad0a3ae26ab5c99b1fe2c0a6e23ba763))
* **admin:** run playlist generation as a polled job so Cloudflare can't kill it ([#1173](https://github.com/perminder-klair/subwave/issues/1173)) ([eed415a](https://github.com/perminder-klair/subwave/commit/eed415a5d17acf01ed8f1c776accf3d6c146d518))
* **admin:** stop the Rundown's save from scrolling out of reach ([#1177](https://github.com/perminder-klair/subwave/issues/1177)) ([89da3ff](https://github.com/perminder-klair/subwave/commit/89da3ffcc98601de7ee1ad630e163be4dbfb8f61))
* **web:** admin UI polish — imaging width, dash manual-voice design, New station button ([#1170](https://github.com/perminder-klair/subwave/issues/1170)) ([3c8eb83](https://github.com/perminder-klair/subwave/commit/3c8eb83245b99892a842754330a630df14a1a259))
* **web:** hide station-disabled skills and clamp descriptions in persona skills card ([#1168](https://github.com/perminder-klair/subwave/issues/1168)) ([a7353e1](https://github.com/perminder-klair/subwave/commit/a7353e188bf99b1b54eec0f70f33289a4d90cfbc))


### Documentation

* **readme:** refresh features list + compact screenshot thumbs ([#1169](https://github.com/perminder-klair/subwave/issues/1169)) ([63c6fb5](https://github.com/perminder-klair/subwave/commit/63c6fb505f40e17773e3873d80ea94c0983ae9b9))
* split CLAUDE.md into per-directory memory files ([#1178](https://github.com/perminder-klair/subwave/issues/1178)) ([9bf6852](https://github.com/perminder-klair/subwave/commit/9bf6852d02dfd35e45d5f664bad94d1c5d928921))


### Refactors

* split the twelve longest controller and web files ([#1176](https://github.com/perminder-klair/subwave/issues/1176)) ([7610498](https://github.com/perminder-klair/subwave/commit/761049863d4ed9ea3877e17168fc5d73aaf028e3))

## [0.47.0](https://github.com/perminder-klair/subwave/compare/v0.46.0...v0.47.0) (2026-07-24)


### Features

* **admin:** configure Navidrome from Settings → Music source ([#1160](https://github.com/perminder-klair/subwave/issues/1160)) ([90bedfe](https://github.com/perminder-klair/subwave/commit/90bedfe57d54322a41d9a307781ef0b82abe34e9))
* **broadcast:** vocal-aware + stem-blend transitions ([#1086](https://github.com/perminder-klair/subwave/issues/1086)) ([3014f7d](https://github.com/perminder-klair/subwave/commit/3014f7db521df16d197070b658d3db2b15127b60))
* multi-station profiles — independent state dirs switchable from admin ([#1156](https://github.com/perminder-klair/subwave/issues/1156)) ([2d41c2e](https://github.com/perminder-klair/subwave/commit/2d41c2ef6f5d2c38447cb6ee6319d5629911e7bb))
* **web:** accessibility & UI-fundamentals pass (shadscan 41→72), plus landing broadsheet polish ([#1149](https://github.com/perminder-klair/subwave/issues/1149)) ([5a2a170](https://github.com/perminder-klair/subwave/commit/5a2a17018090881cfef2cdd200c06f851dfb3e24))
* **web:** list view option for the Skills, Shows and DJs rosters ([#1152](https://github.com/perminder-klair/subwave/issues/1152)) ([db6241f](https://github.com/perminder-klair/subwave/commit/db6241f28f838cfa505ecd4268a14c2e3b63d03f))
* **web:** track-change transitions for the five CSS-only skins ([#1153](https://github.com/perminder-klair/subwave/issues/1153)) ([4a3da8c](https://github.com/perminder-klair/subwave/commit/4a3da8c8a680503164aba2a39ad2417cb8791499))


### Bug Fixes

* **stations:** env-configured badge + on-air name sync for station profiles ([#1161](https://github.com/perminder-klair/subwave/issues/1161)) ([e25bd84](https://github.com/perminder-klair/subwave/commit/e25bd841b42fc3054130b101e0cb9474612971a3))
* **web:** say which provider bills tag-moods vs embeddings in the tagging UI ([#1163](https://github.com/perminder-klair/subwave/issues/1163)) ([cbb8db6](https://github.com/perminder-klair/subwave/commit/cbb8db6ad8d6cb6f26d8125d9209f6908c074728))
* **web:** steady the admin scrollbar and drop the generic panel loader ([#1154](https://github.com/perminder-klair/subwave/issues/1154)) ([472498a](https://github.com/perminder-klair/subwave/commit/472498af7629b4454978cef94bb99c051e8f8b14))
* **web:** stop admin dropdowns shifting the page by the scrollbar width ([#1151](https://github.com/perminder-klair/subwave/issues/1151)) ([338a1a6](https://github.com/perminder-klair/subwave/commit/338a1a64c4181b55b9e33d5947515cda6c8c8ffe))


### Refactors

* **web:** drop the Stations link from the admin System nav ([#1159](https://github.com/perminder-klair/subwave/issues/1159)) ([316c087](https://github.com/perminder-klair/subwave/commit/316c087eb64a6728216b180840baa82aafc43d32))

## [0.46.0](https://github.com/perminder-klair/subwave/compare/v0.45.0...v0.46.0) (2026-07-23)


### Features

* **dj:** instrumental beds under between-track links ([#1072](https://github.com/perminder-klair/subwave/issues/1072)) ([d1986a4](https://github.com/perminder-klair/subwave/commit/d1986a410471b0ed6559f062f5406252b63737f5))
* **imaging:** protect the built-in bed & generate beds via ElevenLabs Music ([#1144](https://github.com/perminder-klair/subwave/issues/1144)) ([bb1b617](https://github.com/perminder-klair/subwave/commit/bb1b617735480a2a853e5cca9045ede96539dca3))
* **web:** collapsible Library submenu (Playlists + Observatory) in admin sidebar ([#1145](https://github.com/perminder-klair/subwave/issues/1145)) ([bc29ec0](https://github.com/perminder-klair/subwave/commit/bc29ec0e124b5b8f8e90e3dc6d070930a358b937))
* **web:** move Jingles / SFX / Beds to their own Imaging admin page ([#1131](https://github.com/perminder-klair/subwave/issues/1131)) ([19049c8](https://github.com/perminder-klair/subwave/commit/19049c89b5fd497e7fe68006b3983ff83d79ffef))
* **web:** operator-editable moods on a dedicated /admin/moods page ([#1137](https://github.com/perminder-klair/subwave/issues/1137)) ([34f2fd0](https://github.com/perminder-klair/subwave/commit/34f2fd0c463557075f4eec0315983ee38b0f468f))
* **web:** rebuild the admin shell on shadcn Sidebar ([#1140](https://github.com/perminder-klair/subwave/issues/1140)) ([f0545e7](https://github.com/perminder-klair/subwave/commit/f0545e7b886863f790e68ebabaec0ca1f621e7b3))
* **web:** redesign /admin/imaging with editorial layout ([#1136](https://github.com/perminder-klair/subwave/issues/1136)) ([6a639ca](https://github.com/perminder-klair/subwave/commit/6a639ca21add608cd44c6bdc97c6f3485f8921c3))
* **web:** shared admin loading/empty/error states ([#1146](https://github.com/perminder-klair/subwave/issues/1146)) ([90db930](https://github.com/perminder-klair/subwave/commit/90db93086945eacd07d9a2b5fe607c41a5ec2fe6))


### Bug Fixes

* **analyzer:** stop mass false-positive vocal tags ([#1125](https://github.com/perminder-klair/subwave/issues/1125)) ([#1135](https://github.com/perminder-klair/subwave/issues/1135)) ([6a57172](https://github.com/perminder-klair/subwave/commit/6a57172d9efa6b582285f40a9f4c6ad6d97fca24))
* **picker:** enforce back-to-back artist variety on the agent path ([#1124](https://github.com/perminder-klair/subwave/issues/1124)) ([#1134](https://github.com/perminder-klair/subwave/issues/1134)) ([0e53ff6](https://github.com/perminder-klair/subwave/commit/0e53ff65669385096e2eb3913d017ff5d0601f72))
* **settings:** tolerate stale theme ids instead of bricking show saves & restores ([#1141](https://github.com/perminder-klair/subwave/issues/1141)) ([ffdda14](https://github.com/perminder-klair/subwave/commit/ffdda144e492ed7bc53f2d744f4b717e8cd186de))
* **stream:** per-mount burst sizing + measured listener lag for now-playing alignment ([#1138](https://github.com/perminder-klair/subwave/issues/1138)) ([f199521](https://github.com/perminder-klair/subwave/commit/f1995215dafe1e628fc6916fd5f7cd42934acb1f))
* **tts:** chunk long Chatterbox input to stop autoregressive garbling ([#1130](https://github.com/perminder-klair/subwave/issues/1130)) ([#1133](https://github.com/perminder-klair/subwave/issues/1133)) ([de08199](https://github.com/perminder-klair/subwave/commit/de08199d6bf6f5566d3cb548d1acde8ae27ee8ca))
* **web:** card-wrap admin Imaging sections to match Moods/Skills ([#1143](https://github.com/perminder-klair/subwave/issues/1143)) ([f6bd82f](https://github.com/perminder-klair/subwave/commit/f6bd82f2659467da62bd9d5441b252a46ee5cec4))


### Performance

* **web:** stream /stations + /shows behind Suspense boundaries ([#1126](https://github.com/perminder-klair/subwave/issues/1126)) ([bf8a7e1](https://github.com/perminder-klair/subwave/commit/bf8a7e1a0e1ffc4e660fcc89fc8e65c8315b5b9b))


### Documentation

* **web:** link the native desktop app across landing, manual, admin, and README ([#1132](https://github.com/perminder-klair/subwave/issues/1132)) ([9b299a9](https://github.com/perminder-klair/subwave/commit/9b299a948ef3ee2db420a72f43d06af9617d24a9))
* **web:** reflect Moods & Imaging admin pages in manual + landing ([#1139](https://github.com/perminder-klair/subwave/issues/1139)) ([97711f3](https://github.com/perminder-klair/subwave/commit/97711f37bea064f59cce522dc1f1165718984aaf))

## [0.45.0](https://github.com/perminder-klair/subwave/compare/v0.44.0...v0.45.0) (2026-07-21)


### Features

* **admin:** API key field for the openai-compatible cloud TTS provider ([#1107](https://github.com/perminder-klair/subwave/issues/1107)) ([4472f00](https://github.com/perminder-klair/subwave/commit/4472f00e85044328012f45fd8ee39553c603006c))
* **admin:** humanize help copy + card-style section headers ([25add59](https://github.com/perminder-klair/subwave/commit/25add59d45ebd600ccdb5c04f3c4fdf8f6632872))
* **admin:** playlist recipe panel bg + shadcn scrollbars ([070cbc9](https://github.com/perminder-klair/subwave/commit/070cbc9fed88bf6ed4debd3e02a37c7aaf20cc36))
* CUDA analyzer flavour + quiet-times analysis gate ([#1099](https://github.com/perminder-klair/subwave/issues/1099)) ([#1102](https://github.com/perminder-klair/subwave/issues/1102)) ([ce0b3ac](https://github.com/perminder-klair/subwave/commit/ce0b3acd5a6d106149c4793ca09e91249e6a2863))
* **personas:** raise DJ soul cap from 1000 to 2000 chars ([#1105](https://github.com/perminder-klair/subwave/issues/1105)) ([#1113](https://github.com/perminder-klair/subwave/issues/1113)) ([802172c](https://github.com/perminder-klair/subwave/commit/802172c6d14e355f6fdadbdd2ddf629028c7f7b5))
* **privacy:** private station mode — hidden player + stream listener auth ([#478](https://github.com/perminder-klair/subwave/issues/478)) ([#1058](https://github.com/perminder-klair/subwave/issues/1058)) ([aaacca2](https://github.com/perminder-klair/subwave/commit/aaacca25797a83127e0cf4f90ed4c3baa5e5af06))
* **skins:** more contrast on the classic, subamp and tty players ([a1b91a3](https://github.com/perminder-klair/subwave/commit/a1b91a3fb8f70d29c679df31261c817968ce8dff))
* **themes:** distinct fonts per built-in theme + clear stale tokens on switch ([#1112](https://github.com/perminder-klair/subwave/issues/1112)) ([2ed2b8a](https://github.com/perminder-klair/subwave/commit/2ed2b8a9b7d9777a4f04480c1fd61b50b997e6bd))
* **themes:** expand token system for depth, hierarchy, colour & type ([a82acd2](https://github.com/perminder-klair/subwave/commit/a82acd28304fba84cc7cb79148b9d1d6d7fec377))
* **themes:** live preview in the theme builder ([73a4fdd](https://github.com/perminder-klair/subwave/commit/73a4fdd833eb3fb0048a18b2d5aa9ef3a075915b))
* **themes:** modal theme editor with edit, + image-sourced built-ins ([58c3782](https://github.com/perminder-klair/subwave/commit/58c3782b78b983b75fe93b6f3c162a1fe75cc085))
* **themes:** rework built-ins for depth + add Press & Neon ([03e1ab2](https://github.com/perminder-klair/subwave/commit/03e1ab231b5b477b56da2f86ec5e0ec4c53f564f))
* **themes:** surgical spec-4 touchups — accent-2 + ink-faint ([f59b412](https://github.com/perminder-klair/subwave/commit/f59b412cbdfd963269473e23448694c0e3dc661a))
* **themes:** theme editor + image-sourced built-ins, admin humanize, skin contrast ([90ff4c8](https://github.com/perminder-klair/subwave/commit/90ff4c8ac1d2e0b4d8a6a92a98feb6b20ef88f91))
* **themes:** themeable mono font (--mono-font) ([234d5b6](https://github.com/perminder-klair/subwave/commit/234d5b67e6dcd5d0c17fe3df096d9f568aac4081))


### Bug Fixes

* **admin:** higher-contrast muted + larger read-copy for legibility ([c1f04ab](https://github.com/perminder-klair/subwave/commit/c1f04ab212899658aeb14d589a9831e278e771d2))
* **admin:** lift the shell nav + header for contrast ([717aae2](https://github.com/perminder-klair/subwave/commit/717aae2ce70c4f12293214247bd569f186f87ec7))
* **admin:** make persona Discard actually revert unsaved edits ([#1106](https://github.com/perminder-klair/subwave/issues/1106)) ([#1115](https://github.com/perminder-klair/subwave/issues/1115)) ([78590be](https://github.com/perminder-klair/subwave/commit/78590bee0e986db8ff2dc3ca0d7a96285ab4e13f))
* **admin:** nav + header use card-bg, matching the other panels ([9c549ee](https://github.com/perminder-klair/subwave/commit/9c549ee0a149777f7f243875779c7766ef5998df))
* **app:** align now-playing with listener audio ([#1117](https://github.com/perminder-klair/subwave/issues/1117)) ([d2f9f51](https://github.com/perminder-klair/subwave/commit/d2f9f5180b2859dc3348ce0347a04886d068a05b))
* **shows:** one-directional, boundary-aware genre matching for strict shows ([#1116](https://github.com/perminder-klair/subwave/issues/1116)) ([40ad544](https://github.com/perminder-klair/subwave/commit/40ad544306db8fde129c0d5979a8b46e9904ac34))
* **stream:** align now-playing with listener audio, size burst in seconds ([#1114](https://github.com/perminder-klair/subwave/issues/1114)) ([2f36225](https://github.com/perminder-klair/subwave/commit/2f3622554d347904836b48105870beb7e4014d76))


### Documentation

* **themes:** theme foundation design spec ([781bc61](https://github.com/perminder-klair/subwave/commit/781bc61b5c7f76de7c9934e3c2cdf8b45b7a2e2b))

## [0.44.0](https://github.com/perminder-klair/subwave/compare/v0.43.0...v0.44.0) (2026-07-19)


### Features

* **app:** like button for the on-air track ([#1100](https://github.com/perminder-klair/subwave/issues/1100)) ([6adaa67](https://github.com/perminder-klair/subwave/commit/6adaa6772fa8b0a2413d024db79b1c0669d86e2d))
* **app:** listener-selectable stream format with MP3 floor ([#1075](https://github.com/perminder-klair/subwave/issues/1075)) ([495e99b](https://github.com/perminder-klair/subwave/commit/495e99b2824216ef6f6371d9e66a1eb7bcd521b2))
* **app:** visible remove button for saved stations ([#1096](https://github.com/perminder-klair/subwave/issues/1096)) ([9e82a07](https://github.com/perminder-klair/subwave/commit/9e82a074a30ef1147a5d2016377224a45719f216))
* **settings:** separate on-air location from weather location ([#1093](https://github.com/perminder-klair/subwave/issues/1093)) ([130b0fe](https://github.com/perminder-klair/subwave/commit/130b0fefe6430dbedd0d67a154f668abf56b236d))
* **tts:** discover cloud TTS voices instead of typing ids blind ([#1094](https://github.com/perminder-klair/subwave/issues/1094)) ([1bc7265](https://github.com/perminder-klair/subwave/commit/1bc7265c34b5ae95b947e048ac0d0b00d46a4b75))
* **web:** station-level social/embed description ([#1091](https://github.com/perminder-klair/subwave/issues/1091)) ([48c9d62](https://github.com/perminder-klair/subwave/commit/48c9d62f5b07a0514335b0267de4b296c3d8079f))


### Bug Fixes

* **analyzer:** pre-decode files libsndfile can't open once via ffmpeg ([#1089](https://github.com/perminder-klair/subwave/issues/1089)) ([6465b93](https://github.com/perminder-klair/subwave/commit/6465b93a69fbc71f2e1f97f75d62a94a81449cb3)), closes [#1073](https://github.com/perminder-klair/subwave/issues/1073)
* **broadcast:** make ICY metadata on Ogg mounts an operator toggle ([#1052](https://github.com/perminder-klair/subwave/issues/1052)) ([#1097](https://github.com/perminder-klair/subwave/issues/1097)) ([fa3e15d](https://github.com/perminder-klair/subwave/commit/fa3e15de1a982d692c47b1b73f98c7bc7a39081f))
* **dj:** air show handoffs at a track boundary, in the right voice ([#1090](https://github.com/perminder-klair/subwave/issues/1090)) ([a63ec99](https://github.com/perminder-klair/subwave/commit/a63ec9973b2bd9c27c7735b67e94fc7d87acc20c))
* **dj:** frame request intros for air time, not write time ([#1092](https://github.com/perminder-klair/subwave/issues/1092)) ([53f8780](https://github.com/perminder-klair/subwave/commit/53f87809c541cd2dba70110b9dc3f28eb46f0006))
* per-provider base URLs for locca and openai-compatible ([#1082](https://github.com/perminder-klair/subwave/issues/1082)) ([#1083](https://github.com/perminder-klair/subwave/issues/1083)) ([021db50](https://github.com/perminder-klair/subwave/commit/021db50d06abefe5eeb9a69da3c84666cc9ae811))
* **scheduler:** stamp loudness gain on auto.m3u fallback tracks ([#1071](https://github.com/perminder-klair/subwave/issues/1071)) ([03204c0](https://github.com/perminder-klair/subwave/commit/03204c00358a069dca2e8efd18f9bafdb619f5c7))
* **tts:** fall back to the configured default engine before Piper ([#1095](https://github.com/perminder-klair/subwave/issues/1095)) ([9466927](https://github.com/perminder-klair/subwave/commit/946692721f8f9ca481693b52f1b64e8f7821979f))

## [0.43.0](https://github.com/perminder-klair/subwave/compare/v0.42.1...v0.43.0) (2026-07-17)


### Features

* **admin:** fold Playlists + Observatory into Library doorways ([5de5b17](https://github.com/perminder-klair/subwave/commit/5de5b17671063bb11a086790d5fcc4b6c87d6a81))
* **admin:** LLM-generated manual-voice prompt suggestions ([#1063](https://github.com/perminder-klair/subwave/issues/1063)) ([be8cd40](https://github.com/perminder-klair/subwave/commit/be8cd40726831a4d6a58ce1d6d124b3d9c754e93))
* **admin:** speak the persona's language in the voice Play sample ([#1064](https://github.com/perminder-klair/subwave/issues/1064)) ([708da37](https://github.com/perminder-klair/subwave/commit/708da374cb3f10bbdc734087b8407021f57c9c81))
* **broadcast:** idle-pause the programme when nobody is listening ([#1066](https://github.com/perminder-klair/subwave/issues/1066)) ([704541f](https://github.com/perminder-klair/subwave/commit/704541fff490f95f26e7a0764c4f00c7f1c5dc2f))
* **library:** durable play history with show context + admin History tab ([#1065](https://github.com/perminder-klair/subwave/issues/1065)) ([3694be4](https://github.com/perminder-klair/subwave/commit/3694be4c62132ee273daf76f8f336f951d8e4424))
* **library:** multi-genre tags via OpenSubsonic genres array ([#1068](https://github.com/perminder-klair/subwave/issues/1068)) ([d303cfb](https://github.com/perminder-klair/subwave/commit/d303cfbb6db2a53189eeaf52f37579eb4892b902))
* **likes:** listener heart button with Navidrome star sync + AI DJ influence ([#1060](https://github.com/perminder-klair/subwave/issues/1060)) ([83aca5e](https://github.com/perminder-klair/subwave/commit/83aca5e7002c3510f186ce273d6afc49827814ba))
* **llm:** send OpenRouter app-attribution headers on every request ([#1062](https://github.com/perminder-klair/subwave/issues/1062)) ([b1bb6c8](https://github.com/perminder-klair/subwave/commit/b1bb6c81d271b7616f0f4de51d1d8e5b71861a01))
* **observatory:** production polish — honest legends, projection status, queue-on-air, search fly-to, deep links, keyboard + mobile ([#1076](https://github.com/perminder-klair/subwave/issues/1076)) ([cdc2eeb](https://github.com/perminder-klair/subwave/commit/cdc2eeb1387e139086ffeef83f24bf15d423f50c))
* **playlist-builder:** open full-height studio — list-first deck redesign ([1eea1fe](https://github.com/perminder-klair/subwave/commit/1eea1fe7efadc8feff41ef53cfe4a0c6ed048bba))
* **playlist-gen:** artists / tempo / release-year filters + genre typeahead ([29fc33c](https://github.com/perminder-klair/subwave/commit/29fc33c2d32fd3a563d9a7a14c2a37db0c18e5f5))
* **playlist-gen:** track-length band — min/max anchors ([0cfec07](https://github.com/perminder-klair/subwave/commit/0cfec078d435228cf7c754c8dd19c8c83d293b4a))
* **shows:** timed schedule override — pin a show for N hours ([#1067](https://github.com/perminder-klair/subwave/issues/1067)) ([a525ace](https://github.com/perminder-klair/subwave/commit/a525ace771535f72f5541a53355e14c4c6088423))
* **web:** add X and Reddit links to landing footer ([#1074](https://github.com/perminder-klair/subwave/issues/1074)) ([76da695](https://github.com/perminder-klair/subwave/commit/76da69537a4efa766acf91004ce722c1712b7ec2))
* **web:** magical playlist builder — /admin/playlists ([9e26957](https://github.com/perminder-klair/subwave/commit/9e269574ee48c0162efd66bb0e8252fe8bd0cb08))
* **web:** platter tonearm rides the groove with track progress ([#1070](https://github.com/perminder-klair/subwave/issues/1070)) ([ce53aa0](https://github.com/perminder-klair/subwave/commit/ce53aa0d696b9470f5df63b3d1e6b799346d0e89))
* **web:** surface TTS engine availability before selection ([#585](https://github.com/perminder-klair/subwave/issues/585)) ([#1061](https://github.com/perminder-klair/subwave/issues/1061)) ([18fa0f0](https://github.com/perminder-klair/subwave/commit/18fa0f06708962451ce09ba64b432dc895860d91))


### Bug Fixes

* **admin:** let the Library hero title + subtitle run one line ([2415ae8](https://github.com/perminder-klair/subwave/commit/2415ae8aff00f4ce5f1e2b5bcea8d90c66c45270))
* **broadcast:** update track metadata on Ogg FLAC/Opus streams ([#1052](https://github.com/perminder-klair/subwave/issues/1052)) ([#1056](https://github.com/perminder-klair/subwave/issues/1056)) ([0569bf8](https://github.com/perminder-klair/subwave/commit/0569bf80548e5c0bfddc32470d7208b231a4586a))
* **doctor:** retry fast-failing Navidrome ping before alarming the admin banner ([#1069](https://github.com/perminder-klair/subwave/issues/1069)) ([1f85c6e](https://github.com/perminder-klair/subwave/commit/1f85c6e2afb5a8a80ab07a498a103d8235c52d82))
* **picker:** judge era by original release year, not compilation date ([#842](https://github.com/perminder-klair/subwave/issues/842)) ([#1059](https://github.com/perminder-klair/subwave/issues/1059)) ([c6421d4](https://github.com/perminder-klair/subwave/commit/c6421d4f8dfd6c5fead0854a63405b2a48ad3b85))
* **playlists:** merge library tags into GET /playlists/:id entries ([5f19db6](https://github.com/perminder-klair/subwave/commit/5f19db61af65c63a73a3861637f083e27bd6fad1))
* **web:** resolve SEO/share metadata from runtime SITE_URL, fix titles and twitter cards ([#1077](https://github.com/perminder-klair/subwave/issues/1077)) ([50bdcf0](https://github.com/perminder-klair/subwave/commit/50bdcf09e3b40d5e3259b6cc36a494b89f064df2))


### Documentation

* remove shipped design specs ([7e41d7a](https://github.com/perminder-klair/subwave/commit/7e41d7a9b41ff3600da8d3176b11335c05a30986))

## [0.42.1](https://github.com/perminder-klair/subwave/compare/v0.42.0...v0.42.1) (2026-07-15)


### Bug Fixes

* **cli:** sync stale compose files + clear wizard/uninstall drift ([#1043](https://github.com/perminder-klair/subwave/issues/1043)) ([#1047](https://github.com/perminder-klair/subwave/issues/1047)) ([7663008](https://github.com/perminder-klair/subwave/commit/76630089b0c6d25acbca8f26fe38bfc2edaad3e4))
* **llm:** don't send a thinking budget to Gemma models ([#1044](https://github.com/perminder-klair/subwave/issues/1044)) ([#1045](https://github.com/perminder-klair/subwave/issues/1045)) ([8346a7a](https://github.com/perminder-klair/subwave/commit/8346a7a7320024a12f4f3980849b4537a34182a7))
* **web:** add missing On: label to Playlist-only (strict) hint ([#1050](https://github.com/perminder-klair/subwave/issues/1050)) ([421deab](https://github.com/perminder-klair/subwave/commit/421deab0f5ef7edd567a2d68e945cc648c295d95))
* **web:** Platter — tonearm on right grooves + START button hover ([#1046](https://github.com/perminder-klair/subwave/issues/1046)) ([9dd55f1](https://github.com/perminder-klair/subwave/commit/9dd55f140fafffc0508cdc5dc75360ce5af79848))
* **web:** spool cassette scales to fit on short viewports (#iPad Mini) ([#1053](https://github.com/perminder-klair/subwave/issues/1053)) ([e5d1aeb](https://github.com/perminder-klair/subwave/commit/e5d1aebc2524dd13977b6faad4afcf37a3ca143f))


### Documentation

* **web:** manual/themes → Skins & Themes (6 skins + reference player) ([#1051](https://github.com/perminder-klair/subwave/issues/1051)) ([69eae2a](https://github.com/perminder-klair/subwave/commit/69eae2a4769361111909e77c748ca8f20cb092d1))

## [0.42.0](https://github.com/perminder-klair/subwave/compare/v0.41.0...v0.42.0) (2026-07-14)


### Features

* **admin:** audience time-of-day chart + live device/listen-time breakdown on Stats ([#1030](https://github.com/perminder-klair/subwave/issues/1030)) ([a83a607](https://github.com/perminder-klair/subwave/commit/a83a607a0d8a78726845a435f42aea77ee4a0f41))
* **admin:** redesign show cards with host/guest faces + mode kickers ([#1025](https://github.com/perminder-klair/subwave/issues/1025)) ([312343d](https://github.com/perminder-klair/subwave/commit/312343d1062ea8ba5381165c12b497408ecb897f))
* **admin:** slate cards for /admin/skills and /admin/personas ([#1026](https://github.com/perminder-klair/subwave/issues/1026)) ([2830ebd](https://github.com/perminder-klair/subwave/commit/2830ebdb9d8c22d899525c662945bc1aded72ff4))
* **community:** live catalog fetch + shows type + subwave-community ([#1019](https://github.com/perminder-klair/subwave/issues/1019)) ([df9b995](https://github.com/perminder-klair/subwave/commit/df9b995d1dd9b0277f721fb063ac503c9f7a275a))
* **web:** modular player — shell + skin architecture, five skins, live switching ([#995](https://github.com/perminder-klair/subwave/issues/995)) ([3881227](https://github.com/perminder-klair/subwave/commit/3881227919e75016db9a22bc3121d952cc88cc84))
* **web:** Platter skin (new) + Spool redesign + tune-in overlay toggle ([#1036](https://github.com/perminder-klair/subwave/issues/1036)) ([cd4ecc5](https://github.com/perminder-klair/subwave/commit/cd4ecc5789242ba48b24d70ce0d5baca4b2e4b10))


### Bug Fixes

* **admin:** keep library browse genre/year/sort filters on one row ([#1024](https://github.com/perminder-klair/subwave/issues/1024)) ([ddec4ac](https://github.com/perminder-klair/subwave/commit/ddec4ac4727730a879cc5845238ed8573b906f74))
* **admin:** prominent pending-restart banner with one-click apply ([#1029](https://github.com/perminder-klair/subwave/issues/1029)) ([01d1afb](https://github.com/perminder-klair/subwave/commit/01d1afb089c738dbb0dbc43f92da86cd841ad754))
* **admin:** remove name→tags gap on persona & skill cards ([#1040](https://github.com/perminder-klair/subwave/issues/1040)) ([d94555d](https://github.com/perminder-klair/subwave/commit/d94555dedb4c57f3d012bdbb31eb24083e69ac3a))
* **caddy:** route /stream.flac, /stream.aac, /listen.* in the AIO edge ([#1027](https://github.com/perminder-klair/subwave/issues/1027)) ([0552945](https://github.com/perminder-klair/subwave/commit/0552945cd69222f7c5538c65c7055480f4f2325b))
* **controller:** clip over-length programme plan fields instead of discarding the whole plan ([#1035](https://github.com/perminder-klair/subwave/issues/1035)) ([11ecd71](https://github.com/perminder-klair/subwave/commit/11ecd71e2de2eb8011108983976cde9190161a30))
* **web:** mobile skin polish — Drift, Subamp, TTY, Platter ([#1037](https://github.com/perminder-klair/subwave/issues/1037)) ([9e36e1d](https://github.com/perminder-klair/subwave/commit/9e36e1d814d933c49c1c0ae7f33b24db26be1be6))
* **web:** Platter — desktop track history + mobile controls/chips polish ([#1041](https://github.com/perminder-klair/subwave/issues/1041)) ([f1321cb](https://github.com/perminder-klair/subwave/commit/f1321cbd2dce50b5de218e00647b163a9dc49038))
* **web:** Spool desktop — 2-row layout, Recently rewound to bottom shelf ([#1039](https://github.com/perminder-klair/subwave/issues/1039)) ([595504d](https://github.com/perminder-klair/subwave/commit/595504d83911267e23cddb3ebb3450b66c43e07b))

## [0.41.0](https://github.com/perminder-klair/subwave/compare/v0.40.0...v0.41.0) (2026-07-12)


### Features

* **admin:** add Ko-fi and Discord links to the sidebar ([#1020](https://github.com/perminder-klair/subwave/issues/1020)) ([1bf3ea7](https://github.com/perminder-klair/subwave/commit/1bf3ea74c3b3e50a569905362bbb2f257ec1b551))
* **admin:** adopt AI Elements components across the admin panels ([#1009](https://github.com/perminder-klair/subwave/issues/1009)) ([08a2a43](https://github.com/perminder-klair/subwave/commit/08a2a43594bd2ecb4eab9101a1edb1f4a1ebb41b))
* **admin:** cancel button for queued tracks on the dash ([#1006](https://github.com/perminder-klair/subwave/issues/1006)) ([0e6a2f9](https://github.com/perminder-klair/subwave/commit/0e6a2f90ea9235deb07f942d79f564a5db2b0c32))
* **admin:** surface Navidrome-unreachable banner across admin ([#1014](https://github.com/perminder-klair/subwave/issues/1014)) ([978ebf9](https://github.com/perminder-klair/subwave/commit/978ebf92cd430ce01ad1d27b4a24559ecd6910fd))
* **library:** never-play blocklist + admin library redesign ([#1008](https://github.com/perminder-klair/subwave/issues/1008)) ([f61946a](https://github.com/perminder-klair/subwave/commit/f61946a2f6c00cc3e94382007ac7aac7efe6df22))
* **loudness:** ReplayGain-first loudness source + stereo BS.1770 measurement ([#998](https://github.com/perminder-klair/subwave/issues/998)) ([#1005](https://github.com/perminder-klair/subwave/issues/1005)) ([a50e49f](https://github.com/perminder-klair/subwave/commit/a50e49f2baab91860ccb98726d0b93c3b005958f))
* **observatory:** move MAP SIZE and RESET DIAL into the top header ([#1010](https://github.com/perminder-klair/subwave/issues/1010)) ([3a9800d](https://github.com/perminder-klair/subwave/commit/3a9800d9a1d8ad3dd69034d42c239becbb217809))
* **player:** deeper live-stream buffering to survive poor cellular coverage ([#1001](https://github.com/perminder-klair/subwave/issues/1001)) ([0e42f6f](https://github.com/perminder-klair/subwave/commit/0e42f6f9480bdcab44a78f1bd98eb8f368f3b0f8))
* **skills:** add Commute check-in community skill ([#1000](https://github.com/perminder-klair/subwave/issues/1000)) ([43c7160](https://github.com/perminder-klair/subwave/commit/43c71601939e5ad37cf8e4b2d243e7188c12d6c3))
* **skills:** tags, filter/sort, and assign-to-DJs from the skill editor ([#1007](https://github.com/perminder-klair/subwave/issues/1007)) ([42f6190](https://github.com/perminder-klair/subwave/commit/42f61906975ad91196f41a541430bcb7e682f3ae))


### Bug Fixes

* **admin:** remove failing/warning count badge from DJ Doc header link ([#1011](https://github.com/perminder-klair/subwave/issues/1011)) ([d0b6204](https://github.com/perminder-klair/subwave/commit/d0b620412b5b3957e59eb508bc75ef76f18b7563))
* **analyzer:** raise worker stdout line limit so /embed-text batches don't 500 ([#1002](https://github.com/perminder-klair/subwave/issues/1002)) ([fab3301](https://github.com/perminder-klair/subwave/commit/fab330100143115759e00bb76ee8c466c7f186bc)), closes [#996](https://github.com/perminder-klair/subwave/issues/996)
* **app:** pause + drop stream when iOS output device disappears ([#992](https://github.com/perminder-klair/subwave/issues/992)) ([#1003](https://github.com/perminder-klair/subwave/issues/1003)) ([f47fafb](https://github.com/perminder-klair/subwave/commit/f47fafb8f39ccc79baaea83abcd3c13bc8753c55))
* **broadcast:** keep jingle stingers from talking over the DJ + allow disabling jingles ([#997](https://github.com/perminder-klair/subwave/issues/997)) ([#1004](https://github.com/perminder-klair/subwave/issues/1004)) ([eee300b](https://github.com/perminder-klair/subwave/commit/eee300b29e147ba7449c6fe815b2ddbde54c70cc))
* **dj:** locale-aware spoken clock + deterministic hourly time phrase ([#1016](https://github.com/perminder-klair/subwave/issues/1016)) ([121dada](https://github.com/perminder-klair/subwave/commit/121dadae9ad2e462a7b1694acf7434a9002914cf))
* **llm:** raise connection-test token budget above OpenAI Responses API minimum ([#1015](https://github.com/perminder-klair/subwave/issues/1015)) ([b1da909](https://github.com/perminder-klair/subwave/commit/b1da9097e56a07aa015596ee5ca13b304b35f6ca))
* **shows:** wire excluded playlists into pick paths + make strict filters actually strict ([#1018](https://github.com/perminder-klair/subwave/issues/1018)) ([02ec7d5](https://github.com/perminder-klair/subwave/commit/02ec7d526ad35ad4486ddb5a6f0b08ea8dd7f9ec))
* **web:** visualiser — distinct low-end bars, and a Safari dead-analyser watchdog ([#988](https://github.com/perminder-klair/subwave/issues/988)) ([4d82da2](https://github.com/perminder-klair/subwave/commit/4d82da28f67b699356e622df7a7301698a2d2b7b))


### Documentation

* **manual:** fact-check and expand the How the DJ Works page ([#989](https://github.com/perminder-klair/subwave/issues/989)) ([1f3a2e5](https://github.com/perminder-klair/subwave/commit/1f3a2e5b1cbea31022cb7e354e952c5134b05a15))

## [0.40.0](https://github.com/perminder-klair/subwave/compare/v0.39.0...v0.40.0) (2026-07-10)


### Features

* **admin:** booth-log prompt summaries, shadcn scroll areas, segment fire pads ([#958](https://github.com/perminder-klair/subwave/issues/958)) ([5897729](https://github.com/perminder-klair/subwave/commit/5897729de48afd95afc615e1ea5a158c17d32dc4))
* **admin:** library search paging, sounds-like search mode, URL-persisted state ([#967](https://github.com/perminder-klair/subwave/issues/967)) ([5049787](https://github.com/perminder-klair/subwave/commit/504978700c5a0ab0e09be118e8a53e64db63cb57))
* **admin:** per-call TTS log in the debug panel's TTS routing card ([#960](https://github.com/perminder-klair/subwave/issues/960)) ([a24a5c3](https://github.com/perminder-klair/subwave/commit/a24a5c307375109753879e51920f3bdf89088f5c))
* **admin:** support multi-file jingle import ([#952](https://github.com/perminder-klair/subwave/issues/952)) ([990b035](https://github.com/perminder-klair/subwave/commit/990b0351f1e7305fbed3df11cc301d1a1ea31a78))
* **app:** web-player parity, sleep timer, Google Cast + AirPlay connectivity ([#970](https://github.com/perminder-klair/subwave/issues/970)) ([0b060a3](https://github.com/perminder-klair/subwave/commit/0b060a3a2c69b525af6913ee43033043f9c2c9f3))
* **broadcast:** configurable Icecast listener cap (ICECAST_MAX_CLIENTS) ([#978](https://github.com/perminder-klair/subwave/issues/978)) ([3a56a1b](https://github.com/perminder-klair/subwave/commit/3a56a1be2422efa9dfc47f215edcd09cdd27d627))
* **connect:** discoverable API — explorer, playground, HTTP MCP ([#928](https://github.com/perminder-klair/subwave/issues/928)) ([6ac4b0c](https://github.com/perminder-klair/subwave/commit/6ac4b0c7a6f1ae861426b3f1ce126e45fb495f13))
* **dj:** add ElevenLabs v3 audio-tag hint to the system prompt ([#916](https://github.com/perminder-klair/subwave/issues/916)) ([718f5fa](https://github.com/perminder-klair/subwave/commit/718f5fafe574d2845294cd23fc33a3ea72b79a3e))
* **library:** manual playlist creation in admin library + Navidrome library-scoping docs ([#704](https://github.com/perminder-klair/subwave/issues/704)) ([#953](https://github.com/perminder-klair/subwave/issues/953)) ([aa0f046](https://github.com/perminder-klair/subwave/commit/aa0f046944a5daa877418b9efea4598153cde68d))
* **llm:** pool-mode segment path, pick prompt diet, and llm-bench harness ([#961](https://github.com/perminder-klair/subwave/issues/961)) ([42ca3ac](https://github.com/perminder-klair/subwave/commit/42ca3ac3edb3fc2f27e4658fa9a0d692c6545856))
* **mix:** tail-loudness-shaped exit canvas + boundary-key matching ([#972](https://github.com/perminder-klair/subwave/issues/972)) ([69cea9a](https://github.com/perminder-klair/subwave/commit/69cea9a70be2ff8bf06f9ae65a96ebe71e57db40))
* **observatory:** WebGL galaxy renderer replaces SVG + canvas maps ([#957](https://github.com/perminder-klair/subwave/issues/957)) ([35bcda2](https://github.com/perminder-klair/subwave/commit/35bcda22b852344cdd81380b1188256061d5c640))
* **personas:** system-prompt template library with switching + modal editor ([#955](https://github.com/perminder-klair/subwave/issues/955)) ([d1f00c3](https://github.com/perminder-klair/subwave/commit/d1f00c3dc86b51c340ce9e6a3152caed42457bac))
* **search:** Brave Search API as web-search backend ([#623](https://github.com/perminder-klair/subwave/issues/623)) ([#984](https://github.com/perminder-klair/subwave/issues/984)) ([a82a23c](https://github.com/perminder-klair/subwave/commit/a82a23c9fd435cdf2d23ff0a781368c82441e1d0))
* **shows:** multi-value genre/mood/energy/era show filters ([#929](https://github.com/perminder-klair/subwave/issues/929)) ([#951](https://github.com/perminder-klair/subwave/issues/951)) ([53e0524](https://github.com/perminder-klair/subwave/commit/53e052418eed03c7fe4f9dbba65b996d14056b9a))
* **stations:** add Radio Parra Vergara ([#944](https://github.com/perminder-klair/subwave/issues/944)) ([5e06195](https://github.com/perminder-klair/subwave/commit/5e06195b3b9bf84d3a7fd53d0f7fa6e22076f9af))
* **tools:** import track analysis from AudioMuse-AI ([#934](https://github.com/perminder-klair/subwave/issues/934)) ([5f81f9a](https://github.com/perminder-klair/subwave/commit/5f81f9ae70107ab1cec640d1708644f9b0e542f3))
* **tts:** choose which heavy TTS engines load via TTS_HEAVY_ENGINES ([#956](https://github.com/perminder-klair/subwave/issues/956)) ([3078d4d](https://github.com/perminder-klair/subwave/commit/3078d4dc72ff4deee01fc9603c7f97ca5e93b027))
* **tts:** expose ElevenLabs voice_settings globally under tts.cloud ([#915](https://github.com/perminder-klair/subwave/issues/915)) ([5036bc1](https://github.com/perminder-klair/subwave/commit/5036bc18bb9f17b56b34705eae13430a622f8f20))
* **tts:** operator-editable speech corrections in admin settings ([#981](https://github.com/perminder-klair/subwave/issues/981)) ([c34df62](https://github.com/perminder-klair/subwave/commit/c34df6220e6910df697b4d67d30284d1ddeca0a2))
* **web:** now-playing UX — up-next tease, clock toggle, off-air state, cover placeholder ([#968](https://github.com/perminder-klair/subwave/issues/968)) ([6bd35f6](https://github.com/perminder-klair/subwave/commit/6bd35f625728d4b4ed3e45884c36f663e7e8533b))


### Bug Fixes

* address develop→main review findings (leaked reasoning, ElevenLabs, AudioMuse importer) ([#954](https://github.com/perminder-klair/subwave/issues/954)) ([bbf1be5](https://github.com/perminder-klair/subwave/commit/bbf1be51355fc5708eb936065a0083e3c01c12c5))
* **analyzer:** local backend reports real CLAP/Demucs capability + AIO-aware doctor hints ([#983](https://github.com/perminder-klair/subwave/issues/983)) ([f6ec6ad](https://github.com/perminder-klair/subwave/commit/f6ec6ad71b676261fd8d1240983fe5efc2fe1bb3))
* **dj:** slim the programme-plan capability menu to one line per kind ([#950](https://github.com/perminder-klair/subwave/issues/950)) ([26fb586](https://github.com/perminder-klair/subwave/commit/26fb58642fe96b7f7e977b6358f210e069f38140))
* **doctor:** analyzer heavy-image hints cover non-compose installs ([#974](https://github.com/perminder-klair/subwave/issues/974)) ([ae6d476](https://github.com/perminder-klair/subwave/commit/ae6d476304f77652de4475b0fd7bf60e36eb1f06))
* **llm:** force parallel_tool_calls:false on openai-compatible tool requests ([#945](https://github.com/perminder-klair/subwave/issues/945)) ([c2adb64](https://github.com/perminder-klair/subwave/commit/c2adb64e05eb8149956a123c131a456e04192ecf)), closes [#940](https://github.com/perminder-klair/subwave/issues/940)
* **llm:** honour forceNoThink on openai-compatible/locca picker legs ([#935](https://github.com/perminder-klair/subwave/issues/935)) ([42f78ee](https://github.com/perminder-klair/subwave/commit/42f78eefdcf7289b562af384bb7c5e6b40967c31))
* **llm:** never air truncated reasoning (handoff spoke its own instructions) ([#949](https://github.com/perminder-klair/subwave/issues/949)) ([0ddc54f](https://github.com/perminder-klair/subwave/commit/0ddc54fc7eeb7fdea8135fcb920649a4c5ffc22c))
* **llm:** resolve GLM structured-output and thinking-suppression failures ([#923](https://github.com/perminder-klair/subwave/issues/923)) ([1434e91](https://github.com/perminder-klair/subwave/commit/1434e91acc911fb2c2829df0a29e3e7107dae6ca))
* **picker:** tolerate small-model id transcription slips ([#939](https://github.com/perminder-klair/subwave/issues/939)) ([#948](https://github.com/perminder-klair/subwave/issues/948)) ([233fea6](https://github.com/perminder-klair/subwave/commit/233fea668ac940c58cc20e7a87be66dd09090897))
* **stations:** Brisflix Radio showed offline — url carried a /listen path ([#964](https://github.com/perminder-klair/subwave/issues/964)) ([9f8085f](https://github.com/perminder-klair/subwave/commit/9f8085fed5db99e75763f665016d27716a8b97ff))
* **tts:** apply speech speed locally for openai-compatible cloud TTS ([#982](https://github.com/perminder-klair/subwave/issues/982)) ([bb78a0d](https://github.com/perminder-klair/subwave/commit/bb78a0d910f29f623aaaa02fb00c8c4cd5b98fd9)), closes [#942](https://github.com/perminder-klair/subwave/issues/942)
* **tts:** normalize display text to spoken form; never air intro fragments ([#965](https://github.com/perminder-klair/subwave/issues/965)) ([04c3393](https://github.com/perminder-klair/subwave/commit/04c339321e8b345d3d8544a716a6f99dd47699c0))


### Performance

* **web:** canvas waveform visualizer — log-frequency bars, calm-mode gating ([#973](https://github.com/perminder-klair/subwave/issues/973)) ([4021b21](https://github.com/perminder-klair/subwave/commit/4021b211ab0d593e4fb601f9da682e594e3a06be))


### Documentation

* **skills:** add subwave-discord-release skill ([#941](https://github.com/perminder-klair/subwave/issues/941)) ([e7bc827](https://github.com/perminder-klair/subwave/commit/e7bc82730f982ed7ab43fcde459285528986c893))

## [0.39.0](https://github.com/perminder-klair/subwave/compare/v0.38.1...v0.39.0) (2026-07-08)


### Features

* **archive:** disable hourly archives by default ([#933](https://github.com/perminder-klair/subwave/issues/933)) ([e619e77](https://github.com/perminder-klair/subwave/commit/e619e776482a34a7cc5515e4f5a674218ed0572f))
* **personas:** add Cliff community persona ([#913](https://github.com/perminder-klair/subwave/issues/913)) ([7561658](https://github.com/perminder-klair/subwave/commit/75616589c9918dc40db733233468b49db015b6eb))
* **personas:** stepped-fader behaviour controls with wider frequency + length ladders ([#922](https://github.com/perminder-klair/subwave/issues/922)) ([15736f3](https://github.com/perminder-klair/subwave/commit/15736f3a15a9ae49a73f4cb4d8ee50796589a73e))
* **stations:** add Brisflix Radio ([#925](https://github.com/perminder-klair/subwave/issues/925)) ([789d600](https://github.com/perminder-klair/subwave/commit/789d60048d2742ad7b3f7e24dabcf0a70480a1b5))
* **stations:** add Klair Radio; flagship genre → various ([#931](https://github.com/perminder-klair/subwave/issues/931)) ([48e237d](https://github.com/perminder-klair/subwave/commit/48e237d8a193357c7ef88e8a92de239829dc2b28))
* **web:** resolve GA Measurement ID at runtime (no rebuild needed) ([#932](https://github.com/perminder-klair/subwave/issues/932)) ([48d9b9b](https://github.com/perminder-klair/subwave/commit/48d9b9b9cd52e022a697ee9f656bcfd6f789c431))


### Bug Fixes

* **aio:** warn at boot when /var/sub-wave isn't mounted ([#902](https://github.com/perminder-klair/subwave/issues/902)) ([#921](https://github.com/perminder-klair/subwave/issues/921)) ([d304549](https://github.com/perminder-klair/subwave/commit/d304549a40405ae6a6113c41e0aa416ccc6ef418))
* **backup:** restore custom-theme media before validating settings ([#917](https://github.com/perminder-klair/subwave/issues/917)) ([#920](https://github.com/perminder-klair/subwave/issues/920)) ([2897fcd](https://github.com/perminder-klair/subwave/commit/2897fcdf01853029c0b278226c81e01ef99d9565))
* **llm:** forward repeat_penalty + reasoning_format on the openai-compatible path ([#918](https://github.com/perminder-klair/subwave/issues/918)) ([adc1ede](https://github.com/perminder-klair/subwave/commit/adc1edeeb314308c0de3d89f607744999190f872))
* **llm:** stop runaway &lt;/think&gt; repetition loops leaking to air ([#914](https://github.com/perminder-klair/subwave/issues/914)) ([4ff4b54](https://github.com/perminder-klair/subwave/commit/4ff4b54deebdaa503a9633c6d90d742bc54c4576))
* **skills:** drop nullable on segment object so Gemma-4 keeps its schema ([#906](https://github.com/perminder-klair/subwave/issues/906)) ([#919](https://github.com/perminder-klair/subwave/issues/919)) ([14907dd](https://github.com/perminder-klair/subwave/commit/14907dd471aad69033c266d3abbc3f021aaadd2f))

## [0.38.1](https://github.com/perminder-klair/subwave/compare/v0.38.0...v0.38.1) (2026-07-07)


### Bug Fixes

* **tts:** build the AIO kokoro venv on Python 3.12 so misaki 0.9.4 installs ([#909](https://github.com/perminder-klair/subwave/issues/909)) ([69c66ac](https://github.com/perminder-klair/subwave/commit/69c66ac5a9d61e2b758cbd0d4a2cd23785129f2e))

## [0.38.0](https://github.com/perminder-klair/subwave/compare/v0.37.0...v0.38.0) (2026-07-07)


### Features

* **analyzer:** multi-window CLAP, text-tower search & audio moods, outro-aware transitions ([#894](https://github.com/perminder-klair/subwave/issues/894)) ([eddc138](https://github.com/perminder-klair/subwave/commit/eddc138e4dfe3c9336d0063ecd2d0fee7caa06dc))
* **mcp:** catch the MCP server up with the controller API + on-air sound effects ([#901](https://github.com/perminder-klair/subwave/issues/901)) ([f51f665](https://github.com/perminder-klair/subwave/commit/f51f665b3ac3eb801ff1f7ccd8bb3492f14f9913))
* **personas:** add DJ Rocker community persona ([#893](https://github.com/perminder-klair/subwave/issues/893)) ([6e65536](https://github.com/perminder-klair/subwave/commit/6e655366052719095f6f267baf90b70d1700debc))


### Bug Fixes

* **admin:** stop long festival descriptions from pushing controls off-card ([#898](https://github.com/perminder-klair/subwave/issues/898)) ([#900](https://github.com/perminder-klair/subwave/issues/900)) ([6f79fbb](https://github.com/perminder-klair/subwave/commit/6f79fbb7aad906ad7b4c38bdcc0c9237ba4ed277))
* **dj:** let a show's pinned mood and energy override the daypart wind-down ([#899](https://github.com/perminder-klair/subwave/issues/899)) ([a438fd0](https://github.com/perminder-klair/subwave/commit/a438fd0f4cb9288a66a71bfa9d2927f54b20156b))
* **tts:** honour speech speed for openai-compatible cloud TTS servers ([#897](https://github.com/perminder-klair/subwave/issues/897)) ([9bb5b4f](https://github.com/perminder-klair/subwave/commit/9bb5b4fad1b9b8c4a42700a071cf8c0add2becf1))
* **tts:** install misaki in the AIO image so Kokoro works again ([#896](https://github.com/perminder-klair/subwave/issues/896)) ([033c844](https://github.com/perminder-klair/subwave/commit/033c8443d6623c61cfae976fd9fd83a684a61151))

## [0.37.0](https://github.com/perminder-klair/subwave/compare/v0.36.0...v0.37.0) (2026-07-06)


### Features

* **broadcast:** "chop" DJ transition — accelerating beat-synced crossfader cut ([#861](https://github.com/perminder-klair/subwave/issues/861)) ([5d3ebc2](https://github.com/perminder-klair/subwave/commit/5d3ebc2893f9ad0881f7b827fed206abfed2d9cb))
* **jingles:** ship a sound-designed default station ident ([#886](https://github.com/perminder-klair/subwave/issues/886)) ([96106da](https://github.com/perminder-klair/subwave/commit/96106da44ddaea0fef456f9199e59d69621071b7))
* **observatory:** raise node caps for bigger libraries (default 25k, ceiling 100k) ([#869](https://github.com/perminder-klair/subwave/issues/869)) ([cc84ffd](https://github.com/perminder-klair/subwave/commit/cc84ffd7c89093274e3934b00b700478f14a8d01))
* **personas:** community persona sharing — catalog, install, showcase + submission flow ([#870](https://github.com/perminder-klair/subwave/issues/870)) ([689180d](https://github.com/perminder-klair/subwave/commit/689180df5f2942bf6f894c791a351949b6b19ca8))
* **shows:** guest co-hosts + scripted banter breaks ([#866](https://github.com/perminder-klair/subwave/issues/866)) ([78fe272](https://github.com/perminder-klair/subwave/commit/78fe2729331b75bf1f3e5b4f4cca2f7c84b5a1e4))
* **shows:** Programmes — shows produced as coherent episodes ([#882](https://github.com/perminder-klair/subwave/issues/882)) ([e5c0400](https://github.com/perminder-klair/subwave/commit/e5c04008cd759b82cbed9796692976ddb21f769f))
* **skills:** add DJ Remembrance community skill ([#868](https://github.com/perminder-klair/subwave/issues/868)) ([4543e3b](https://github.com/perminder-klair/subwave/commit/4543e3be98474c1b2bda21c1f52695fa489698a0))
* **skills:** add Giveaway community skill ([#860](https://github.com/perminder-klair/subwave/issues/860)) ([526b432](https://github.com/perminder-klair/subwave/commit/526b43276e0f9b3312a5f1a85bdff0a058061a0a))
* **web:** replace slash favicon with the sunburst disc mark ([#880](https://github.com/perminder-klair/subwave/issues/880)) ([ab8f149](https://github.com/perminder-klair/subwave/commit/ab8f149893daf0b7a5771d30d240984f0fa119dd))


### Bug Fixes

* **dj:** stop time call-outs airing minutes stale ([#872](https://github.com/perminder-klair/subwave/issues/872)) ([f15c56d](https://github.com/perminder-klair/subwave/commit/f15c56d84ad4c1459b7c0bf72f9faba3df59eb42))
* **landing:** a11y + polish touchups across the broadsheet ([#883](https://github.com/perminder-klair/subwave/issues/883)) ([95875d0](https://github.com/perminder-klair/subwave/commit/95875d0abbd35b3037e475f9d6ad400641f18a65))
* **picker:** join library moods/analysis for Subsonic-sourced candidates, treat ID3 bpm 0 as unknown ([#871](https://github.com/perminder-klair/subwave/issues/871)) ([dc6252b](https://github.com/perminder-klair/subwave/commit/dc6252b7bbb13ab52681baa59be6e0be8ae8f406)), closes [#862](https://github.com/perminder-klair/subwave/issues/862)
* **scheduler:** stop auto.m3u repeats — telnet reload + key-based dedup ([#874](https://github.com/perminder-klair/subwave/issues/874)) ([#878](https://github.com/perminder-klair/subwave/issues/878)) ([df06ed2](https://github.com/perminder-klair/subwave/commit/df06ed2b79df36105a2c681011b18cf22ea8cf5a))
* **webhooks:** gate track.play on listener count ([#856](https://github.com/perminder-klair/subwave/issues/856)) ([bdfab76](https://github.com/perminder-klair/subwave/commit/bdfab764e7373bd70604afa7061d0a7ee2ad3a14))
* **web:** transparent favicon so the disc reads as round, not a black square ([#885](https://github.com/perminder-klair/subwave/issues/885)) ([8a36227](https://github.com/perminder-klair/subwave/commit/8a36227da3826bf78c90d48efa8edada25c5a894))


### Documentation

* **landing:** refresh landing page + README with features shipped since mid-June ([#881](https://github.com/perminder-klair/subwave/issues/881)) ([5b44853](https://github.com/perminder-klair/subwave/commit/5b448538ec7e38dc8ffeb52502efb3a8518415a2))
* **manual:** correct the Settings panel list on the admin manual page ([#887](https://github.com/perminder-klair/subwave/issues/887)) ([1fac4d8](https://github.com/perminder-klair/subwave/commit/1fac4d85cae09f845265a6d11688493aa77e380a))
* remove superpowers design specs ([#884](https://github.com/perminder-klair/subwave/issues/884)) ([bf1d784](https://github.com/perminder-klair/subwave/commit/bf1d784692d19a37589f814f6fde660869c44345))

## [0.36.0](https://github.com/perminder-klair/subwave/compare/v0.35.0...v0.36.0) (2026-07-05)


### Features

* **admin/shows:** add blacklisted playlists to shows ([#779](https://github.com/perminder-klair/subwave/issues/779)) ([85d275e](https://github.com/perminder-klair/subwave/commit/85d275e2d71568400b7bd1ce1c88a97ea27c3d62))
* **admin/tagger:** add option to change batch size for LLM tagging ([6e75e39](https://github.com/perminder-klair/subwave/commit/6e75e39fd428a89d7825dbe411139cb37f383b23))
* **broadcast:** air station idents at track boundaries, not mid-song ([#831](https://github.com/perminder-klair/subwave/issues/831)) ([8653de7](https://github.com/perminder-klair/subwave/commit/8653de771842cfcafd12e34275ee7b273e58f278))
* **broadcast:** upgrade Liquidsoap 2.2.5 → 2.4.4 ([#784](https://github.com/perminder-klair/subwave/issues/784)) ([f43e10e](https://github.com/perminder-klair/subwave/commit/f43e10e4048da91e55f442cc99a6200b1ba68869))
* **doctor:** settings-tuning section + settings-aware DJ Doc review ([#845](https://github.com/perminder-klair/subwave/issues/845)) ([3672c44](https://github.com/perminder-klair/subwave/commit/3672c44fb1b5955d147453052b9af641d280cc2c))
* **doctor:** stream results, persist last run + header badge, wire review fixes ([#846](https://github.com/perminder-klair/subwave/issues/846)) ([baffff0](https://github.com/perminder-klair/subwave/commit/baffff0f609c95dd8e56f5f80a5c6d7385cb1a63))
* **landing:** point bottom CTA to stations page ([#850](https://github.com/perminder-klair/subwave/issues/850)) ([8c2f4de](https://github.com/perminder-klair/subwave/commit/8c2f4dedc6e5ce024536537bb0b57a8869898944))
* **llm:** improve the hourly time-check generator ([#834](https://github.com/perminder-klair/subwave/issues/834)) ([387a2ee](https://github.com/perminder-klair/subwave/commit/387a2ee66bf24dba955faf78189be1a5e76f5708))
* **news:** surface buried enumerations as lists in dispatches ([#840](https://github.com/perminder-klair/subwave/issues/840)) ([7312e14](https://github.com/perminder-klair/subwave/commit/7312e1492d89db357c59c3fd904a236ce76b75f5))
* **scrobble:** configurable ListenBrainz API URL for self-hosted scrobbles ([#824](https://github.com/perminder-klair/subwave/issues/824)) ([67af402](https://github.com/perminder-klair/subwave/commit/67af40257a8ed3bc692fd4cec2138ac3cc76158b))
* **skills:** community skill sharing — submit, ship, install ([#782](https://github.com/perminder-klair/subwave/issues/782)) ([aa266be](https://github.com/perminder-klair/subwave/commit/aa266bef4aee44a62009450e6f7c48bd31a6c8a4))
* **skills:** stamp community skill provenance (submitter + dates) ([#847](https://github.com/perminder-klair/subwave/issues/847)) ([643d965](https://github.com/perminder-klair/subwave/commit/643d965a4d80dd3937d9b7171a26fbdbc195ac33))
* **stations:** add ClippyZone FM ([#781](https://github.com/perminder-klair/subwave/issues/781)) ([792e03a](https://github.com/perminder-klair/subwave/commit/792e03ae16e4f1bb567a810b5f9fd465b23e99b4))
* **stations:** add ClippyZone FM ([#823](https://github.com/perminder-klair/subwave/issues/823)) ([a4bc59e](https://github.com/perminder-klair/subwave/commit/a4bc59eb17cefb88dcc2705a36935c7889e26c44))
* **tts:** add support for kokoro multilingual capabilities ([#759](https://github.com/perminder-klair/subwave/issues/759)) ([f123f2a](https://github.com/perminder-klair/subwave/commit/f123f2a1081b7364f1d98ebb0f08c43d47be6e6b))
* **web:** "Back Pages" footer index + masthead print-craft & disc-morph wordmark ([#852](https://github.com/perminder-klair/subwave/issues/852)) ([0f5312a](https://github.com/perminder-klair/subwave/commit/0f5312a3c894939b250cd006254bc41e24c8e6ca))
* **web:** public community-skills showcase page + footer link ([#851](https://github.com/perminder-klair/subwave/issues/851)) ([b3d71cf](https://github.com/perminder-klair/subwave/commit/b3d71cff8cbc42d75195249c32ae21fdccb04453))
* **web:** remember last-used player volume across reloads ([#828](https://github.com/perminder-klair/subwave/issues/828)) ([6f5aef2](https://github.com/perminder-klair/subwave/commit/6f5aef26a02c9b07e173fc6560d75c5775fe1cd9)), closes [#783](https://github.com/perminder-klair/subwave/issues/783)


### Bug Fixes

* **admin/tagger:** make LLM batch-size setting actually persist (supersedes [#778](https://github.com/perminder-klair/subwave/issues/778)) ([a6957fc](https://github.com/perminder-klair/subwave/commit/a6957fc04b45086c1bb63b038dd0ff1400950eca))
* **admin:** stop /debug polling from stacking requests and starving the controller ([#825](https://github.com/perminder-klair/subwave/issues/825)) ([25345ab](https://github.com/perminder-klair/subwave/commit/25345ab41c31b7b2aa4aaf2bed68371ec29fae20))
* **broadcast+aio:** run liquidsoap as root so it can write state after 2.4.4 uid change ([#821](https://github.com/perminder-klair/subwave/issues/821)) ([56c13c7](https://github.com/perminder-klair/subwave/commit/56c13c722df8afe00900ba30207c4c2e6438f4c8))
* **broadcast:** fire transition stingers at the crossfade, bound SFX durations ([#839](https://github.com/perminder-klair/subwave/issues/839)) ([f80e55e](https://github.com/perminder-klair/subwave/commit/f80e55e05a60dcf46ca178cd5600c3b979c34fad))
* **broadcast:** Liquidsoap 2.4.5 — un-stall DJ transition effects + boot log rotation ([#844](https://github.com/perminder-klair/subwave/issues/844)) ([3cbfa21](https://github.com/perminder-klair/subwave/commit/3cbfa21119c8ac5e934bf94686c832607e85dbb7))
* **broadcast:** micro edge fades on DJ voice clips to kill boundary clicks ([#830](https://github.com/perminder-klair/subwave/issues/830)) ([9f6737c](https://github.com/perminder-klair/subwave/commit/9f6737cbf2503169516614ad8003c6da531cf4de))
* **broadcast:** un-silence DJ voice clips — fade.out on request.queue kills the whole clip ([#837](https://github.com/perminder-klair/subwave/issues/837)) ([d49e0d7](https://github.com/perminder-klair/subwave/commit/d49e0d7d6efd1bd329a27702ac864ce116ae18e8))
* **controller:** checkpoint the library DB WAL and shut down cleanly ([#829](https://github.com/perminder-klair/subwave/issues/829)) ([fae6855](https://github.com/perminder-klair/subwave/commit/fae6855d4ec06d51c6d4644ac5ec942be39bd8cc)), closes [#786](https://github.com/perminder-klair/subwave/issues/786)
* **deploy:** stop health-check error scan false-failing on benign log noise ([#838](https://github.com/perminder-klair/subwave/issues/838)) ([b647840](https://github.com/perminder-klair/subwave/commit/b64784033b6dc05f70bcfce18ba0ab2c2405b9b6))
* **dj:** pick under the incoming show's rules near a show boundary ([#836](https://github.com/perminder-klair/subwave/issues/836)) ([6384b76](https://github.com/perminder-klair/subwave/commit/6384b766039e5df43e6b17f408cab94795f80a24))
* **llm:** detect rate limit 429s and honor Retry-After for failover ([#751](https://github.com/perminder-klair/subwave/issues/751)) ([87c9027](https://github.com/perminder-klair/subwave/commit/87c9027582e8078df4b641fad2d1e2680929b708))
* **llm:** harden the djAgentRequest call ([#833](https://github.com/perminder-klair/subwave/issues/833)) ([4c300ec](https://github.com/perminder-klair/subwave/commit/4c300ec151da3ddbf25a98cae0fc5be823c9d70f))
* **llm:** prompt-layer fixes — invented weather, scriptLength on agent paths, homelab/commute framing ([#785](https://github.com/perminder-klair/subwave/issues/785)) ([07543f5](https://github.com/perminder-klair/subwave/commit/07543f50766791d86ea8c42334c34bc1c7b6a8db))
* **ops:** harden installer, CI, and docker runtime ([#788](https://github.com/perminder-klair/subwave/issues/788)) ([b27dc3e](https://github.com/perminder-klair/subwave/commit/b27dc3e0351d16720987ce6c2bedc4790c0a24fe))
* **settings:** persist embedding.batchSize through update() ([1a90d21](https://github.com/perminder-klair/subwave/commit/1a90d21ba1d3e8cb49295c8ecccbad8646023ffb))
* **state:** atomic state-dir writes, retention for logs/archive, now-playing cache ([#848](https://github.com/perminder-klair/subwave/issues/848)) ([7899a45](https://github.com/perminder-klair/subwave/commit/7899a459953a6f8af059beabbefdb5f362053626))


### Documentation

* **news:** dispatch on the four DJ transition effects ([#826](https://github.com/perminder-klair/subwave/issues/826)) ([705a0c3](https://github.com/perminder-klair/subwave/commit/705a0c3f416aec22e64168762f0f397137f64fba))
* **news:** skill-sharing dispatch + refresh manual skills page ([#849](https://github.com/perminder-klair/subwave/issues/849)) ([13b2eab](https://github.com/perminder-klair/subwave/commit/13b2eabcf2aabaea543e7a454cac0daec652ed0a))
* **skills:** document community sharing, catalog install & zip export/import ([#841](https://github.com/perminder-klair/subwave/issues/841)) ([3a4e000](https://github.com/perminder-klair/subwave/commit/3a4e00078d5426dfaa41b487b085516fb192fc27))

## [0.35.0](https://github.com/perminder-klair/subwave/compare/v0.34.1...v0.35.0) (2026-07-03)


### Features

* **admin/shows:** Any mood option + unified Strict filter toggle ([#766](https://github.com/perminder-klair/subwave/issues/766)) ([4b4f1dc](https://github.com/perminder-klair/subwave/commit/4b4f1dc6d006c2d89cb0a2547a12baa7402e857b))
* **audio:** configurable loudness target + peak-aware asymmetric gain clamp ([#758](https://github.com/perminder-klair/subwave/issues/758)) ([1b10331](https://github.com/perminder-klair/subwave/commit/1b10331b7da45b219d9fc9b38efafaca1bf37133))
* **broadcast:** DJ-mode transition effects — filter sweep + echo washout ([#606](https://github.com/perminder-klair/subwave/issues/606)) ([a919386](https://github.com/perminder-klair/subwave/commit/a919386b9785f8ce24f14402f1d036dc4e6961fa))
* **dj:** on-air persona handoff at show boundaries ([#762](https://github.com/perminder-klair/subwave/issues/762)) ([da3ba9d](https://github.com/perminder-klair/subwave/commit/da3ba9da84820335d755f5e0ba9e44c137bf60ae))
* **library:** Reset tab — wipe all tagging data and start fresh ([#753](https://github.com/perminder-klair/subwave/issues/753)) ([a1eef42](https://github.com/perminder-klair/subwave/commit/a1eef428168d50a60c870e46eae6c1174291c154))
* **tagger:** embedding quality — weighted KNN voting, task prefixes, audio fusion, self-check ([#750](https://github.com/perminder-klair/subwave/issues/750)) ([a0ab345](https://github.com/perminder-klair/subwave/commit/a0ab345bfac37abe30256cd6288ed81592979dc1))


### Bug Fixes

* **admin/library:** disable Re-analyse acoustics when no analysis engine is running ([#767](https://github.com/perminder-klair/subwave/issues/767)) ([2cc6b1f](https://github.com/perminder-klair/subwave/commit/2cc6b1f4908746ab43b2adc2d27bf1477bd38ca8))
* **admin/library:** hide Backfill buttons on a virgin library, drop the Analyze label flip ([#756](https://github.com/perminder-klair/subwave/issues/756)) ([6b70475](https://github.com/perminder-klair/subwave/commit/6b7047525b82cec2dc3251e9f7ff7212397d3354))
* **admin/library:** vocal-activity modal checkboxes appear immediately on enable ([#755](https://github.com/perminder-klair/subwave/issues/755)) ([992feed](https://github.com/perminder-klair/subwave/commit/992feed3cc61d1bb694609534a2d419933a94213))
* **admin/shows:** alphabetize genre lean autocomplete options ([#770](https://github.com/perminder-klair/subwave/issues/770)) ([9a02313](https://github.com/perminder-klair/subwave/commit/9a023135bc31186fe9ceb06c92869499052597b9))
* **admin/shows:** touch-safe schedule painting — long-press to paint, tap to toggle, swipe scrolls ([#757](https://github.com/perminder-klair/subwave/issues/757)) ([8ec26bf](https://github.com/perminder-klair/subwave/commit/8ec26bf70045960ae1d0fdfae207aa1478fc502d))
* **app:** send URL basic-auth as a header so iOS AVPlayer can stream ([#764](https://github.com/perminder-klair/subwave/issues/764)) ([#772](https://github.com/perminder-klair/subwave/issues/772)) ([68c3c3a](https://github.com/perminder-klair/subwave/commit/68c3c3a5f709d7a2420b9c0de6d52f4a5c263814))
* **broadcast:** stop hourly archive when station is taken off air ([#768](https://github.com/perminder-klair/subwave/issues/768)) ([aa414dd](https://github.com/perminder-klair/subwave/commit/aa414ddfe7ce8db2f551ce23e22db6cbf93172e7))
* **broadcast:** stop shipping mis-targeted DJ adaptive-blend length ([#749](https://github.com/perminder-klair/subwave/issues/749)) ([#760](https://github.com/perminder-klair/subwave/issues/760)) ([3347249](https://github.com/perminder-klair/subwave/commit/334724915bd2b56301d37903bc7d74578c36bc86))
* **controller/library:** stop post-analysis UI slowdown from fat acoustic rows ([#723](https://github.com/perminder-klair/subwave/issues/723)) ([#771](https://github.com/perminder-klair/subwave/issues/771)) ([0b94f41](https://github.com/perminder-klair/subwave/commit/0b94f41729f8b990e8ee157dcf6908ff7c460fa2))
* **dj-agent:** salvage unknown-id picks and make empty tool results teach ([#763](https://github.com/perminder-klair/subwave/issues/763)) ([c2e4260](https://github.com/perminder-klair/subwave/commit/c2e4260155984522e101a44bac1eac952097ac54))
* **dj-agent:** stop coaching transition effects the persona can't use ([#754](https://github.com/perminder-klair/subwave/issues/754)) ([69c80ff](https://github.com/perminder-klair/subwave/commit/69c80ff10b4c82017d02b9cf460536c666bfce11))
* **dj:** hemisphere-correct season + surface day/night, so the DJ stops describing summer heat in a southern-hemisphere winter ([#765](https://github.com/perminder-klair/subwave/issues/765)) ([1b1b35a](https://github.com/perminder-klair/subwave/commit/1b1b35a0f36e98ba0eccca19a8e00585cb55d6b6))
* **tts:** surface silent engine fallbacks + guide operators to matching-language voices ([#691](https://github.com/perminder-klair/subwave/issues/691), [#725](https://github.com/perminder-klair/subwave/issues/725)) ([#761](https://github.com/perminder-klair/subwave/issues/761)) ([4feca91](https://github.com/perminder-klair/subwave/commit/4feca91f05aeb2750ed008ba09dda95231c538f9))


### Documentation

* **unraid:** explain switching the one-click AIO install to the heavy image ([#747](https://github.com/perminder-klair/subwave/issues/747)) ([40a095f](https://github.com/perminder-klair/subwave/commit/40a095ff8e7aae3965b3f9301f6310a16b0a56dc))

## [0.34.1](https://github.com/perminder-klair/subwave/compare/v0.34.0...v0.34.1) (2026-07-02)


### Bug Fixes

* **aio:** install python3-dev for the diffq sdist build in heavy AIO image ([#744](https://github.com/perminder-klair/subwave/issues/744)) ([a31b2b7](https://github.com/perminder-klair/subwave/commit/a31b2b7620f9b1752df2d98daf3cc643db8e28cb))

## [0.34.0](https://github.com/perminder-klair/subwave/compare/v0.33.0...v0.34.0) (2026-07-02)


### Features

* **admin:** library tagging & embedding-config UX for new operators ([#730](https://github.com/perminder-klair/subwave/issues/730)) ([583ef82](https://github.com/perminder-klair/subwave/commit/583ef82927326fa0abd34869f2305c984df6fd93))
* **analyzer:** split acoustic analyzer into a default-on standalone sidecar image ([#717](https://github.com/perminder-klair/subwave/issues/717)) ([1f790aa](https://github.com/perminder-klair/subwave/commit/1f790aaca5fdd42415cd14b50c5467a1defe6e8d))
* **llm:** add configurable per-call max output tokens ([#712](https://github.com/perminder-klair/subwave/issues/712)) ([#719](https://github.com/perminder-klair/subwave/issues/719)) ([9d72caa](https://github.com/perminder-klair/subwave/commit/9d72caa3e640a8d3f977eb371cc1a0ce7a223bf8))
* **personas:** expand persona limits — soul 400→1000, roster 12→24 ([#722](https://github.com/perminder-klair/subwave/issues/722)) ([#728](https://github.com/perminder-klair/subwave/issues/728)) ([513bfe8](https://github.com/perminder-klair/subwave/commit/513bfe8e70e37a42651de7dd6adc9ae46559e7c3))
* **stations:** add ClippyZone FM ([#733](https://github.com/perminder-klair/subwave/issues/733)) ([a84e78e](https://github.com/perminder-klair/subwave/commit/a84e78e45eaaeb7803541e49219068e8b73ffd8f))


### Bug Fixes

* **admin:** restore Save button when editing the system prompt ([#724](https://github.com/perminder-klair/subwave/issues/724)) ([#729](https://github.com/perminder-klair/subwave/issues/729)) ([d483318](https://github.com/perminder-klair/subwave/commit/d4833186a2fb62e7a07dbc8f24f6af6465455187))
* **analyzer:** lend gcc to the diffq sdist build in heavy images ([#737](https://github.com/perminder-klair/subwave/issues/737)) ([51dc493](https://github.com/perminder-klair/subwave/commit/51dc493ea82df2519f57b90303d56bf23aa4639e))
* **analyzer:** pass HF_TOKEN through to the analyzer sidecar ([#739](https://github.com/perminder-klair/subwave/issues/739)) ([1bc8983](https://github.com/perminder-klair/subwave/commit/1bc89831908799976a84b651a17e8bbda38072d9))
* **embeddings:** make embedding-model changes actually work (fresh + populated) ([#721](https://github.com/perminder-klair/subwave/issues/721)) ([aadd954](https://github.com/perminder-klair/subwave/commit/aadd954479d6fc2f820f9d4fe5d5f97539778575))
* **picker:** skip mood-name playlist match when a show pins playlists ([#718](https://github.com/perminder-klair/subwave/issues/718)) ([9cda732](https://github.com/perminder-klair/subwave/commit/9cda732ab864f2282eff2ddc930c368d07f10a15))
* **queue:** replace _autoMisses heuristic with Liquidsoap telnet sync… ([#637](https://github.com/perminder-klair/subwave/issues/637)) ([b0e3936](https://github.com/perminder-klair/subwave/commit/b0e39364fc788e07a1bc5f083ce4057f9be8e09a))
* **tagger:** mute raw-debug stderr mirror in the standalone tagger ([#740](https://github.com/perminder-klair/subwave/issues/740)) ([b7d6c0c](https://github.com/perminder-klair/subwave/commit/b7d6c0caa4188c25eac206a08206f9f7e6ba16ec))

## [0.33.0](https://github.com/perminder-klair/subwave/compare/v0.32.0...v0.33.0) (2026-06-30)


### Features

* **admin:** full-screen editor dialog + unified list cards ([#708](https://github.com/perminder-klair/subwave/issues/708)) ([d0ebf16](https://github.com/perminder-klair/subwave/commit/d0ebf16ce26941dead52e5c61661689c0c6efa1c))
* **boardcast:** configurable stream bitrate ([#676](https://github.com/perminder-klair/subwave/issues/676)) ([85a9d18](https://github.com/perminder-klair/subwave/commit/85a9d18626f66ffe057089c62b0cdb539bd16a54))
* **shows:** anchor shows to Navidrome playlists ([#701](https://github.com/perminder-klair/subwave/issues/701)) ([56da727](https://github.com/perminder-klair/subwave/commit/56da7276a4b135eefc7133a99d46ef8987d91eae))
* **shows:** in-page show editor with save/delete confirms ([#694](https://github.com/perminder-klair/subwave/issues/694)) ([8d04b1d](https://github.com/perminder-klair/subwave/commit/8d04b1d491fe2ba2e29ed6ecfe5736e59ee4007a))
* **skills:** create, edit & delete skills from the admin UI ([#695](https://github.com/perminder-klair/subwave/issues/695)) ([b5ac6ff](https://github.com/perminder-klair/subwave/commit/b5ac6fffa6c741c51dd88787f5a3430c5ddf3574))
* **skills:** unify built-in & custom skills on one loader + services API ([#698](https://github.com/perminder-klair/subwave/issues/698)) ([1974d03](https://github.com/perminder-klair/subwave/commit/1974d0313aa02aa6b6174e51e0da924b05fdf238))
* **stream:** configurable stream outputs — FLAC mount, Opus bitrate, AAC-LC mount ([#699](https://github.com/perminder-klair/subwave/issues/699)) ([e821086](https://github.com/perminder-klair/subwave/commit/e82108644127830ab38d6f25b809b7b5e9f79a42))
* **tts:** add remote TTS engine for self-hosted HTTP endpoints ([#672](https://github.com/perminder-klair/subwave/issues/672)) ([6d4621d](https://github.com/perminder-klair/subwave/commit/6d4621dab3ea48817a03e4c3d398cd881ba26816))


### Bug Fixes

* **admin:** stop native basic-auth popup on skill edit ([#709](https://github.com/perminder-klair/subwave/issues/709)) ([78b7bdc](https://github.com/perminder-klair/subwave/commit/78b7bdc4bee067c286eb6eee1614282cba59b624))
* **stats:** scroll the pick-source list + reliably wire the docker-socket-proxy ([#693](https://github.com/perminder-klair/subwave/issues/693)) ([ba06f94](https://github.com/perminder-klair/subwave/commit/ba06f94d0be18455a4a962290af9ea7712a8c5a9))

## [0.32.0](https://github.com/perminder-klair/subwave/compare/v0.31.0...v0.32.0) (2026-06-29)


### Features

* **api:** /listen.pls + /listen.m3u tune-in endpoints + now-playing stream block ([#670](https://github.com/perminder-klair/subwave/issues/670)) ([0b1f48f](https://github.com/perminder-klair/subwave/commit/0b1f48f10f622a130cf9310ac641fff06f9d7244))
* **scrobble:** in-admin "Connect to Last.fm", drop the CLI session-key step ([#686](https://github.com/perminder-klair/subwave/issues/686)) ([590eb32](https://github.com/perminder-klair/subwave/commit/590eb32e21797856c1d86290894d2125c13465bc))
* **web:** lite mode to drop blur + animations on low-power devices ([#661](https://github.com/perminder-klair/subwave/issues/661)) ([e77b72c](https://github.com/perminder-klair/subwave/commit/e77b72c69eaf41338b969861dc13525229a35791))
* **web:** visual show editor with genre, persona & theme pickers ([#674](https://github.com/perminder-klair/subwave/issues/674)) ([1d33de6](https://github.com/perminder-klair/subwave/commit/1d33de6242e90ce78792ed6094726198be731d10))


### Bug Fixes

* **app:** clamp DJ thinking line so long scripts don't overlap the waveform ([#668](https://github.com/perminder-klair/subwave/issues/668)) ([0cf58fa](https://github.com/perminder-klair/subwave/commit/0cf58faee5c58be840dce154352707159ea95820))
* **broadcast:** forward-looking DJ links so a request can't make the DJ name a stale track ([#675](https://github.com/perminder-klair/subwave/issues/675)) ([1f9d38d](https://github.com/perminder-klair/subwave/commit/1f9d38d8b2f85e98b5eab07d27297dc7acb8da9a))
* **broadcast:** remove blank.skip that busy-loops at 100% CPU on empty library ([#660](https://github.com/perminder-klair/subwave/issues/660)) ([#665](https://github.com/perminder-klair/subwave/issues/665)) ([643248f](https://github.com/perminder-klair/subwave/commit/643248f2d307799c316b0eeb29984aefbfe5ca9e))
* **broadcast:** rotate jingles on the raw music source so they keep firing ([#687](https://github.com/perminder-klair/subwave/issues/687)) ([f1372ba](https://github.com/perminder-klair/subwave/commit/f1372ba1daf55b8a6f657182b2bf63ca5ae1a48b))
* **build:** copy controller/.npmrc into image so npm install gets legacy-peer-deps ([#678](https://github.com/perminder-klair/subwave/issues/678)) ([c16516c](https://github.com/perminder-klair/subwave/commit/c16516c268d86dd1c9f97c5f28b212a294c6f368))
* **build:** stamp deployed version into images so the admin footer isn't a release behind ([#663](https://github.com/perminder-klair/subwave/issues/663)) ([854f82e](https://github.com/perminder-klair/subwave/commit/854f82e017d276d79f868f712cc4ac483c6d2f5b))
* **caddy:** route /listen.pls + /listen.m3u to the controller ([#689](https://github.com/perminder-klair/subwave/issues/689)) ([d739d95](https://github.com/perminder-klair/subwave/commit/d739d953c86bd8d6e6e96c819c33c29fe805cd3a))
* **llm:** fail over to fallback model on upstream-overload errors ([#671](https://github.com/perminder-klair/subwave/issues/671)) ([#684](https://github.com/perminder-klair/subwave/issues/684)) ([40d57ae](https://github.com/perminder-klair/subwave/commit/40d57ae500faa1e519bf0c262188a2ac8e7ce6d8))
* **llm:** namespace inline API keys per-provider ([#657](https://github.com/perminder-klair/subwave/issues/657)) ([#664](https://github.com/perminder-klair/subwave/issues/664)) ([932f3a6](https://github.com/perminder-klair/subwave/commit/932f3a6d26f16d0ad6cb79530a72bae6653902b5))
* **onboarding:** surface errors and bound timeouts on the Test buttons ([#682](https://github.com/perminder-klair/subwave/issues/682)) ([#683](https://github.com/perminder-klair/subwave/issues/683)) ([66590ba](https://github.com/perminder-klair/subwave/commit/66590baab9e32447fae254a52b9a7ac5fc21c472))
* **tts:** run Chatterbox on RTX 50-series (Blackwell) GPUs ([#685](https://github.com/perminder-klair/subwave/issues/685)) ([53a4751](https://github.com/perminder-klair/subwave/commit/53a4751888491324e3317c7c42adf4e24ebef302))
* **web:** don't false-flag raw LLM-request dumps as warnings in tagging log ([#679](https://github.com/perminder-klair/subwave/issues/679)) ([bc9e562](https://github.com/perminder-klair/subwave/commit/bc9e5621f09a87ad019065e45b9e8eebcefd94af))


### Performance

* **tagger:** parallel enrichment, phase timings, heavy-embedding-model warning ([#662](https://github.com/perminder-klair/subwave/issues/662)) ([7d9f9be](https://github.com/perminder-klair/subwave/commit/7d9f9be211e54e5ec5c20f8449b756f32ec68990))

## [0.31.0](https://github.com/perminder-klair/subwave/compare/v0.30.0...v0.31.0) (2026-06-27)


### Features

* **admin:** add icons + light inactive bg to settings sidebar tabs ([#653](https://github.com/perminder-klair/subwave/issues/653)) ([a8b51f7](https://github.com/perminder-klair/subwave/commit/a8b51f7b16c54ea078888a7c724c809531288843))
* **admin:** card-grid embedding provider picker for the library tagger ([#649](https://github.com/perminder-klair/subwave/issues/649)) ([a61ed6b](https://github.com/perminder-klair/subwave/commit/a61ed6b572fd2539072b34e3d36fb5fde0168b63))
* **admin:** card-grid LLM provider & TTS engine pickers + onboarding model dropdown ([#645](https://github.com/perminder-klair/subwave/issues/645)) ([df052e7](https://github.com/perminder-klair/subwave/commit/df052e7ad528599f25c275f6a3069fe33bdc9e25))
* **admin:** city-search location picker with auto timezone ([#656](https://github.com/perminder-klair/subwave/issues/656)) ([c325995](https://github.com/perminder-klair/subwave/commit/c325995ee5097b05bac66c62d68c141c9bfb709d))
* **admin:** clear-archive button + DELETE /archives endpoint ([#648](https://github.com/perminder-klair/subwave/issues/648)) ([189fe77](https://github.com/perminder-klair/subwave/commit/189fe77fc9bf01ccef48a149511e64396f1698ce))
* **admin:** radio-card TTS engine picker + voice preview ([#151](https://github.com/perminder-klair/subwave/issues/151)) ([#640](https://github.com/perminder-klair/subwave/issues/640)) ([96b4116](https://github.com/perminder-klair/subwave/commit/96b41160bc14d85d67199e518990beec751c0881))
* **admin:** reorder theme tab, left-align create button, add theme removal ([#651](https://github.com/perminder-klair/subwave/issues/651)) ([6d85600](https://github.com/perminder-klair/subwave/commit/6d856001e344394916bcd99bc72878f886b34579))
* **admin:** searchable model discovery dropdown for all providers ([#615](https://github.com/perminder-klair/subwave/issues/615)) ([9936a4b](https://github.com/perminder-klair/subwave/commit/9936a4b5338429fdfca984134b0dbd3703dd9061))
* **tts:** per-engine and per-persona speech-speed multipliers ([#639](https://github.com/perminder-klair/subwave/issues/639)) ([fd5857a](https://github.com/perminder-klair/subwave/commit/fd5857a99c551e4d2d2f3517191ee2a2c93f8d55)), closes [#626](https://github.com/perminder-klair/subwave/issues/626)


### Bug Fixes

* **admin:** reflow theme buttons + reorder archive cards ([#654](https://github.com/perminder-klair/subwave/issues/654)) ([5238a23](https://github.com/perminder-klair/subwave/commit/5238a23cc084e2b1407c7c69563b4da3831919a4))
* **backup:** restore from state/ to bypass proxy upload caps ([#612](https://github.com/perminder-klair/subwave/issues/612)) ([#633](https://github.com/perminder-klair/subwave/issues/633)) ([8ad7862](https://github.com/perminder-klair/subwave/commit/8ad7862c1bc82f0892e1b58d780e2dd4f2e9eda9))
* **broadcast:** enforce max-track-length as a hard on-air cut ([#447](https://github.com/perminder-klair/subwave/issues/447)) ([#636](https://github.com/perminder-klair/subwave/issues/636)) ([01e1606](https://github.com/perminder-klair/subwave/commit/01e160668f3d81eaee12137b74af1078a2e63519))
* **picker:** guard artist/title requests to searchLibrary; disambiguate identifyRequestedTrack from searchByLyrics ([#631](https://github.com/perminder-klair/subwave/issues/631)) ([5237a0b](https://github.com/perminder-klair/subwave/commit/5237a0b5676f8eb1ae47fa9c4cf88624dbe3f61f))
* **picker:** let agent identify songs from pasted lyrics via web search ([#617](https://github.com/perminder-klair/subwave/issues/617)) ([bb3b4e6](https://github.com/perminder-klair/subwave/commit/bb3b4e6cd477d528bdad6b09d253d710d6971103))
* **picker:** non-relaxable count-based no-repeat guard + recent-plays dedup ([#638](https://github.com/perminder-klair/subwave/issues/638)) ([1533c23](https://github.com/perminder-klair/subwave/commit/1533c237de66399f8ad7621190f1e70443558c7e))
* **request:** dedup concurrent listener requests for the same track ([#619](https://github.com/perminder-klair/subwave/issues/619)) ([#635](https://github.com/perminder-klair/subwave/issues/635)) ([9c2abe4](https://github.com/perminder-klair/subwave/commit/9c2abe4bf8e75774955338e8639f7075ace498d7))
* **scheduler:** respect active show genre/era/energy on the fallback playlist ([#629](https://github.com/perminder-klair/subwave/issues/629)) ([#634](https://github.com/perminder-klair/subwave/issues/634)) ([0d3efae](https://github.com/perminder-klair/subwave/commit/0d3efaecbdd100cb8f3486a2734c9528f83daed2))
* **tts:** existsSync Kokoro model/voices in isAvailable() ([#655](https://github.com/perminder-klair/subwave/issues/655)) ([297eb55](https://github.com/perminder-klair/subwave/commit/297eb55071da566c5f57bd87cd35740726e325ab))
* **web:** gate backup tab's disk-list fetch on auth hydration ([#404](https://github.com/perminder-klair/subwave/issues/404)) ([#647](https://github.com/perminder-klair/subwave/issues/647)) ([c8dd8ae](https://github.com/perminder-klair/subwave/commit/c8dd8ae262095663f6d97f67a48981587d8901e1))
* **web:** make the volume knob touch-friendly with a relative vertical drag ([#641](https://github.com/perminder-klair/subwave/issues/641)) ([bc6a526](https://github.com/perminder-klair/subwave/commit/bc6a5267c7383cbc8f6dfa664a3ccabd59a60271)), closes [#627](https://github.com/perminder-klair/subwave/issues/627)
* **web:** reduce admin/doctor horizontal padding on mobile ([#644](https://github.com/perminder-klair/subwave/issues/644)) ([f5c93b5](https://github.com/perminder-klair/subwave/commit/f5c93b5bf34175b495004a33c589f0037ebfca3a))


### Refactors

* **admin:** move hourly archive card from danger zone to archives tab ([#650](https://github.com/perminder-klair/subwave/issues/650)) ([22b6d6e](https://github.com/perminder-klair/subwave/commit/22b6d6e3b89c6dfd8fea0fb07624015acf09f3db))
* **admin:** move jingle & sfx create/import into modals behind buttons ([#652](https://github.com/perminder-klair/subwave/issues/652)) ([dcff131](https://github.com/perminder-klair/subwave/commit/dcff1316d5cb19794841e70de3e994206cc956d0))

## [0.30.0](https://github.com/perminder-klair/subwave/compare/v0.29.0...v0.30.0) (2026-06-26)


### Features

* cap max track length for autonomous picks ([#447](https://github.com/perminder-klair/subwave/issues/447)) ([#601](https://github.com/perminder-klair/subwave/issues/601)) ([edab50d](https://github.com/perminder-klair/subwave/commit/edab50d8895e180cc1618f401c884e495128140b))
* **llm:** daily token usage cap with graceful degradation ([#599](https://github.com/perminder-klair/subwave/issues/599)) ([b9dbeb7](https://github.com/perminder-klair/subwave/commit/b9dbeb740753e46afdee09a2329322f4c5478289)), closes [#552](https://github.com/perminder-klair/subwave/issues/552)
* **picker:** surface moods, energy, duration, instrumental to DJ agent candidates ([#605](https://github.com/perminder-klair/subwave/issues/605)) ([c263b2d](https://github.com/perminder-klair/subwave/commit/c263b2df4f12016272fe66e11951e0c5b0aea88a))
* **picker:** tighten DJ-agent selection criteria and clean its session window ([#608](https://github.com/perminder-klair/subwave/issues/608)) ([63d2aff](https://github.com/perminder-klair/subwave/commit/63d2aff67861fb5bde74035b1a139dc02f4e271a))
* **web:** express max track length cap in seconds, not minutes ([#604](https://github.com/perminder-klair/subwave/issues/604)) ([c59c4d4](https://github.com/perminder-klair/subwave/commit/c59c4d4db5aefacc46579d5c2f793d0dbf196e3b))
* **web:** show app version in admin console footer ([#596](https://github.com/perminder-klair/subwave/issues/596)) ([ca360cd](https://github.com/perminder-klair/subwave/commit/ca360cdc68af902be9dea31fd95e4a93d28c8704))


### Bug Fixes

* **dj-agent:** gate mid-run link guidance on wantLink ([#610](https://github.com/perminder-klair/subwave/issues/610)) ([c5643bf](https://github.com/perminder-klair/subwave/commit/c5643bf8d52defb353643e8da16127ce537aa929))
* **embedding:** stop chat-provider switch from silently breaking vector search ([#607](https://github.com/perminder-klair/subwave/issues/607)) ([b382e18](https://github.com/perminder-klair/subwave/commit/b382e18b7bc4b6786f0712826a0b3e03d276ad1b))
* **picker:** stop artist/track over-repetition from three sources ([#603](https://github.com/perminder-klair/subwave/issues/603)) ([5fbd1cf](https://github.com/perminder-klair/subwave/commit/5fbd1cfa0e8a4e29e6fe55490b8abe689910f355))
* **player:** tie the DJ thinking line to the on-air track ([#546](https://github.com/perminder-klair/subwave/issues/546)) ([#597](https://github.com/perminder-klair/subwave/issues/597)) ([03478d3](https://github.com/perminder-klair/subwave/commit/03478d3dca53682411e51803846d59e6d1f2a78b))
* **sfx:** align under-voice stingers with the DJ's first word ([#609](https://github.com/perminder-klair/subwave/issues/609)) ([69d924d](https://github.com/perminder-klair/subwave/commit/69d924d5762ef0f5853596feda6366f552acf66f))
* **web:** derive manual guide count from GUIDE array ([#600](https://github.com/perminder-klair/subwave/issues/600)) ([babe2ab](https://github.com/perminder-klair/subwave/commit/babe2ab9f7566548403d4604caeda463a7bfc50d))

## [0.29.0](https://github.com/perminder-klair/subwave/compare/v0.28.0...v0.29.0) (2026-06-25)


### Features

* add Requesty as an OpenAI-compatible LLM provider ([#539](https://github.com/perminder-klair/subwave/issues/539)) ([ebd4521](https://github.com/perminder-klair/subwave/commit/ebd4521281cc74dc6789faa3f8f4fccd54291b54))
* **admin:** DJ Doc — station diagnostics + LLM review ([#582](https://github.com/perminder-klair/subwave/issues/582)) ([379ca1d](https://github.com/perminder-klair/subwave/commit/379ca1df1b37beef67543ae2193815a8fe726db0))
* **doctor:** catch weak-model structured-output failures + sharpen DJ Doc UX ([#592](https://github.com/perminder-klair/subwave/issues/592)) ([004bbac](https://github.com/perminder-klair/subwave/commit/004bbac88e057987c323222235f11f2ed23c4607))
* **llm:** opt-in tool_choice knob for forced-tool servers ([#570](https://github.com/perminder-klair/subwave/issues/570)) ([#588](https://github.com/perminder-klair/subwave/issues/588)) ([ec1498f](https://github.com/perminder-klair/subwave/commit/ec1498fe9daf6fbc98b1859121c7fe1a51603b78))
* **stations:** add WHIG, The Hig ([#581](https://github.com/perminder-klair/subwave/issues/581)) ([b40cfea](https://github.com/perminder-klair/subwave/commit/b40cfeaccc00a47b5db7f1305cb0a043c29b3119))
* **stations:** add WHIG, The Hig ([#591](https://github.com/perminder-klair/subwave/issues/591)) ([0461d00](https://github.com/perminder-klair/subwave/commit/0461d001f3121f9a6867966a00ea55c3f3053569))
* **tts:** pass persona soul to OpenAI TTS instructions ([#579](https://github.com/perminder-klair/subwave/issues/579)) ([#586](https://github.com/perminder-klair/subwave/issues/586)) ([0dd5a09](https://github.com/perminder-klair/subwave/commit/0dd5a093f4003d28de8168b8009690f09be5141e))


### Bug Fixes

* **controller:** persist curiosity dedup across restarts ([#577](https://github.com/perminder-klair/subwave/issues/577)) ([#587](https://github.com/perminder-klair/subwave/issues/587)) ([a95c987](https://github.com/perminder-klair/subwave/commit/a95c9871ab74c21f7d8a8cc686afd8ef01533eee))
* **picker:** gate embedding-backed discovery tools when the index is empty ([8f16d20](https://github.com/perminder-klair/subwave/commit/8f16d202a93aa8debc162d60402257d4112972ee))
* **web:** keep the DJ announcement clear of the visualizer ([#576](https://github.com/perminder-klair/subwave/issues/576)) ([#589](https://github.com/perminder-klair/subwave/issues/589)) ([f58abbf](https://github.com/perminder-klair/subwave/commit/f58abbffc8a8a1ddbb1530ccbc404159761d375c))

## [0.28.0](https://github.com/perminder-klair/subwave/compare/v0.27.0...v0.28.0) (2026-06-23)


### Features

* **app:** trust user-installed CAs on Android & clarify TLS failures ([#458](https://github.com/perminder-klair/subwave/issues/458)) ([#550](https://github.com/perminder-klair/subwave/issues/550)) ([1327ec9](https://github.com/perminder-klair/subwave/commit/1327ec99d11b7f19f3a310832f856fc4a758e21a))
* **library:** surface tts-heavy setup docs when the acoustic engine is off ([#559](https://github.com/perminder-klair/subwave/issues/559)) ([9af92cd](https://github.com/perminder-klair/subwave/commit/9af92cde4133dffeaf1aaaf3ba03c689842648e8)), closes [#553](https://github.com/perminder-klair/subwave/issues/553)
* **tts-heavy:** GPU opt-in for Chatterbox + Voices manual page & guide ([#562](https://github.com/perminder-klair/subwave/issues/562)) ([351a46d](https://github.com/perminder-klair/subwave/commit/351a46d01e26ef0b1735971a2311677da34aaeec))
* **web:** Booth Buddy DJ-line mascot with station toggle ([#563](https://github.com/perminder-klair/subwave/issues/563)) ([385a753](https://github.com/perminder-klair/subwave/commit/385a7539c91bbe338bbee508057194a4cdb3dc61))


### Bug Fixes

* **admin:** make AI show/persona generators tolerant of partial model output ([#556](https://github.com/perminder-klair/subwave/issues/556)) ([29bc697](https://github.com/perminder-klair/subwave/commit/29bc6973ec3812eb897be25951120f4fd0cbfcb4))
* **app:** replace gorhom sheet + drop gesture-handler stack to fix Android dead-touch (New Arch) ([#561](https://github.com/perminder-klair/subwave/issues/561)) ([b2d0a4a](https://github.com/perminder-klair/subwave/commit/b2d0a4ae5ce57e834262b06967977f99f560f670))
* **app:** request drawer hangs on "Closing…" after the first request ([#542](https://github.com/perminder-klair/subwave/issues/542)) ([0f7e22d](https://github.com/perminder-klair/subwave/commit/0f7e22d077607999a157bc7abf43ff88ce566d69))
* **dj-agent:** don't record a phantom pick when the dedup guard drops a track ([#548](https://github.com/perminder-klair/subwave/issues/548)) ([a8c8f44](https://github.com/perminder-klair/subwave/commit/a8c8f44027b35134ecfcd43b0d9b243fc131c6e9))
* **dj:** apply persona language to agent segments + cloud TTS ([#558](https://github.com/perminder-klair/subwave/issues/558)) ([#564](https://github.com/perminder-klair/subwave/issues/564)) ([04f3678](https://github.com/perminder-klair/subwave/commit/04f36787569070005a4a3445f5c62f505697238d))
* **embedding:** handle provider-prefixed model names in dim lookup ([ba5ae3e](https://github.com/perminder-klair/subwave/commit/ba5ae3e22507a3f4d537fab219c12b059ae7667e))
* **embedding:** honour EMBEDDING_API_KEY across providers (completes [#535](https://github.com/perminder-klair/subwave/issues/535)) ([#549](https://github.com/perminder-klair/subwave/issues/549)) ([676c9f6](https://github.com/perminder-klair/subwave/commit/676c9f6e2f1fb2dc4a0218957211d1991e52eb04))
* **library:** make Last.fm tag enrichment reachable from every path ([#541](https://github.com/perminder-klair/subwave/issues/541)) ([1b2e0d4](https://github.com/perminder-klair/subwave/commit/1b2e0d4be6d6a9e2497b921c688f71f0b461d817))
* **llm:** keep the DJ from failing loud when gemma ignores the forced done tool ([#555](https://github.com/perminder-klair/subwave/issues/555)) ([#560](https://github.com/perminder-klair/subwave/issues/560)) ([135ef0d](https://github.com/perminder-klair/subwave/commit/135ef0d54c3ef53f3790f9496ecdb7f9cc11920e))
* **personas:** mark "on air" by the effective persona, not the default ([#540](https://github.com/perminder-klair/subwave/issues/540)) ([175751b](https://github.com/perminder-klair/subwave/commit/175751b4ca74ab4a51ae851db70e6a872f0876eb))
* **queue:** deduplicate track pushes to prevent stacking ([#538](https://github.com/perminder-klair/subwave/issues/538)) ([43d3893](https://github.com/perminder-klair/subwave/commit/43d3893d8cf41ade9d7d0a1cd8f493452575753e))

## [0.27.0](https://github.com/perminder-klair/subwave/compare/v0.26.1...v0.27.0) (2026-06-23)


### Features

* **app:** diagnose connection failures and add an HTTP/HTTPS toggle in onboarding ([#458](https://github.com/perminder-klair/subwave/issues/458)) ([#527](https://github.com/perminder-klair/subwave/issues/527)) ([1762793](https://github.com/perminder-klair/subwave/commit/17627933f74e92e1face2cba4dc63171da064b5b))
* **controller:** fetch Last.fm artist tags directly via the Last.fm API ([#514](https://github.com/perminder-klair/subwave/issues/514)) ([ba3696e](https://github.com/perminder-klair/subwave/commit/ba3696ed9ad3685de73af2750807272d9a7fc36e))
* **controller:** persist last 10 raw LLM requests to a rolling log file ([#515](https://github.com/perminder-klair/subwave/issues/515)) ([11ccee0](https://github.com/perminder-klair/subwave/commit/11ccee0269e1b0f73ed618fca49c8829f391837a))
* **personas:** redesign editor — rotary tone dials, LED voice meter, full-width roster ([#526](https://github.com/perminder-klair/subwave/issues/526)) ([ca5ef25](https://github.com/perminder-klair/subwave/commit/ca5ef25036d10595e294dda99f5c10cef4a64dcc))
* **picker:** add per-show strict genre lean (hard-filter the pool, soft fallback) ([#516](https://github.com/perminder-klair/subwave/issues/516)) ([b23b8ff](https://github.com/perminder-klair/subwave/commit/b23b8ff59cd060afa762f84457facf3dca49b3b6))
* **skills:** make traffic brief region-agnostic and sharper ([#509](https://github.com/perminder-klair/subwave/issues/509)) ([7310f5d](https://github.com/perminder-klair/subwave/commit/7310f5dbd96b8de67ea800cfc582bdf5e21319b6))


### Bug Fixes

* **admin:** de-glitch shows add/edit modal + frosted backdrop ([#519](https://github.com/perminder-klair/subwave/issues/519)) ([36f947c](https://github.com/perminder-klair/subwave/commit/36f947c0a281c268a87656284ce080903b443361))
* **auth:** harden admin auth with timing-safe comparison and brute-force lockoutFix/admin auth timing bruteforce ([#491](https://github.com/perminder-klair/subwave/issues/491)) ([83195e5](https://github.com/perminder-klair/subwave/commit/83195e583044c7988ec54d24e456efb4010f9f13))
* **auth:** reset brute-force counter after lockout window expires ([#517](https://github.com/perminder-klair/subwave/issues/517)) ([55f17af](https://github.com/perminder-klair/subwave/commit/55f17af46fe6805282434bcb33a6863a58abc8ca))
* **embeddings:** support OpenRouter as an embedding provider ([#522](https://github.com/perminder-klair/subwave/issues/522)) ([#523](https://github.com/perminder-klair/subwave/issues/523)) ([403b3b8](https://github.com/perminder-klair/subwave/commit/403b3b89969e2bc56f1b632e97f84c8b04f6991b))
* **personas:** give feedback when adding a persona ([#518](https://github.com/perminder-klair/subwave/issues/518)) ([cc899c0](https://github.com/perminder-klair/subwave/commit/cc899c0075f24119ce4c456743f136751ffedd54))
* **unraid:** lowercase CA app name to "subwave" + broaden search terms (discoverability) ([#512](https://github.com/perminder-klair/subwave/issues/512)) ([a1d49c4](https://github.com/perminder-klair/subwave/commit/a1d49c46879956f845a3a19ce3af4f487db749d4))
* **web:** resolve schedule "On now" in station timezone, not browser ([#510](https://github.com/perminder-klair/subwave/issues/510)) ([1033d6f](https://github.com/perminder-klair/subwave/commit/1033d6f4d3dd88a0bca880f12cc034e4ce7cfa88))


### Documentation

* **unraid:** make BYO reverse-proxy (NPM/SWAG/Traefik) guidance front-and-center ([#513](https://github.com/perminder-klair/subwave/issues/513)) ([9793302](https://github.com/perminder-klair/subwave/commit/9793302fab43061d761cc0a973b7d5e7976911e2))
* **unraid:** mark CA listing live, humanize Overview + setup pages, add news dispatch ([#507](https://github.com/perminder-klair/subwave/issues/507)) ([9254956](https://github.com/perminder-klair/subwave/commit/9254956062dd353369f933fceb3c7b181581a00a))

## [0.26.1](https://github.com/perminder-klair/subwave/compare/v0.26.0...v0.26.1) (2026-06-22)


### Bug Fixes

* **build:** publish subwave-aio amd64-only (arm64 webbuild fails under QEMU) ([#503](https://github.com/perminder-klair/subwave/issues/503)) ([e06d7ff](https://github.com/perminder-klair/subwave/commit/e06d7ff65f17741862fbf9eb1f6f4725b5e0c87e))

## [0.26.0](https://github.com/perminder-klair/subwave/compare/v0.25.0...v0.26.0) (2026-06-21)


### Features

* **admin:** AI "describe it → auto-fill" for personas, shows & themes ([#492](https://github.com/perminder-klair/subwave/issues/492)) ([7e77451](https://github.com/perminder-klair/subwave/commit/7e77451d0fcdd56785c478d1a3dedc51394745d4))
* **dj:** per-persona tone dials (humour, local colour, warmth) + anti-cliché ([#470](https://github.com/perminder-klair/subwave/issues/470)) ([1d9e586](https://github.com/perminder-klair/subwave/commit/1d9e58611b0f5a118ce7c3ab45bcc517aa0548f5))
* **unraid:** all-in-one image + Community Applications one-click install ([#499](https://github.com/perminder-klair/subwave/issues/499)) ([29332e0](https://github.com/perminder-klair/subwave/commit/29332e0162f9ede50e6754ceb4150138b8d10abb))


### Bug Fixes

* **onboarding:** redirect unconfigured player to wizard, Punjab default + coords, drop jingles ([#498](https://github.com/perminder-klair/subwave/issues/498)) ([1fde280](https://github.com/perminder-klair/subwave/commit/1fde2807eda4697fe1614e1c18bc48d6b19745fa))
* **tagger:** hide chat-only providers from the embedding picker ([#493](https://github.com/perminder-klair/subwave/issues/493)) ([#497](https://github.com/perminder-klair/subwave/issues/497)) ([678bf7f](https://github.com/perminder-klair/subwave/commit/678bf7f9bb9f472f4fed69f0ff1aadddd916a79f))
* **web:** clamp DJ thinking line so long scripts don't shove artwork under the header ([#486](https://github.com/perminder-klair/subwave/issues/486)) ([2540fc3](https://github.com/perminder-klair/subwave/commit/2540fc3095b675fc170cd6442b253fb66f1f5763))


### Documentation

* **news:** dispatch on running Chatterbox on an nvidia GPU ([#487](https://github.com/perminder-klair/subwave/issues/487)) ([aebfa7f](https://github.com/perminder-klair/subwave/commit/aebfa7f50a03f0eea06a1d5c70265438bc481e32))

## [0.25.0](https://github.com/perminder-klair/subwave/compare/v0.24.0...v0.25.0) (2026-06-21)


### Features

* **app:** support HTTP (cleartext) stations on iOS and Android ([#464](https://github.com/perminder-klair/subwave/issues/464)) ([dfe8fbf](https://github.com/perminder-klair/subwave/commit/dfe8fbf2de5491fdfb3a4fc7610f8a2cfd05db42))
* **dj:** per-skill context allow-lists; stop weather dominating DJ patter ([#471](https://github.com/perminder-klair/subwave/issues/471)) ([#482](https://github.com/perminder-klair/subwave/issues/482)) ([53abe6e](https://github.com/perminder-klair/subwave/commit/53abe6e0a24defe2530c3b33760ab4cdff3bad5b))
* import operator-supplied jingles and sound effects ([#468](https://github.com/perminder-klair/subwave/issues/468)) ([2511119](https://github.com/perminder-klair/subwave/commit/25111193a69b0bf23cd0b3c48b25d4a8621bc5bf))
* **stats:** scrollable Stats lists + per-container system resources ([#480](https://github.com/perminder-klair/subwave/issues/480)) ([8570932](https://github.com/perminder-klair/subwave/commit/8570932828c8acfc46f19287ca50ed18071a6e13))
* **tools:** Jamendo CC-track bulk-pull for demo library ([#465](https://github.com/perminder-klair/subwave/issues/465)) ([7b59324](https://github.com/perminder-klair/subwave/commit/7b593242b5dee6691fbbb445e9ff576eb6a99818))
* **tts:** per-engine + per-persona DJ voice gain dial ([#473](https://github.com/perminder-klair/subwave/issues/473)) ([bd3b203](https://github.com/perminder-klair/subwave/commit/bd3b203be9b7a84c8f9c92725ac9ba15c8b2c264))


### Bug Fixes

* **app:** consent before silent https→http downgrade in onboarding ([#472](https://github.com/perminder-klair/subwave/issues/472)) ([01cfaea](https://github.com/perminder-klair/subwave/commit/01cfaea65886b01109b1cb008687f8a863f3fb6b))
* **app:** remove Android Auto declaration rejected by Google Play ([#477](https://github.com/perminder-klair/subwave/issues/477)) ([468ff36](https://github.com/perminder-klair/subwave/commit/468ff3634963ce6d97c1174378997d9e8d65ad7d))
* **controller/llm:** route locca picker through done-tool, not native ([#467](https://github.com/perminder-klair/subwave/issues/467)) ([1a6ec25](https://github.com/perminder-klair/subwave/commit/1a6ec25e907543bab361c88fe50c72cfe7e8670e))
* **controller/llm:** route openai-compatible picker through done-tool, not native ([#474](https://github.com/perminder-klair/subwave/issues/474)) ([353c974](https://github.com/perminder-klair/subwave/commit/353c9742232bb6e4e2971607659a4b97bedee195))
* **stats:** read container metrics via docker-socket-proxy, not the raw socket ([#481](https://github.com/perminder-klair/subwave/issues/481)) ([7a4abbb](https://github.com/perminder-klair/subwave/commit/7a4abbbed7640099b089cd1d423c5893afc54456))
* transient stream-status no longer tears down playback ([#463](https://github.com/perminder-klair/subwave/issues/463), rebased to develop) ([#466](https://github.com/perminder-klair/subwave/issues/466)) ([8910200](https://github.com/perminder-klair/subwave/commit/891020024d4e8c9b07fe4996b984934eceb3ece2))

## [0.24.0](https://github.com/perminder-klair/subwave/compare/v0.23.0...v0.24.0) (2026-06-20)


### Features

* **app:** surface Now-Playing on CarPlay & Android Auto ([#444](https://github.com/perminder-klair/subwave/issues/444)) ([59da3a4](https://github.com/perminder-klair/subwave/commit/59da3a409ec0c4ac7d5242767dd9eada308bff3e))
* **shows:** steer per-show music by genre, decade, and energy ([#453](https://github.com/perminder-klair/subwave/issues/453)) ([422f888](https://github.com/perminder-klair/subwave/commit/422f8882930347a8a7913ad3f7ccd03a7a06896c))
* **stats:** show audience sources (referrers, geo, sessions) on admin Stats ([#456](https://github.com/perminder-klair/subwave/issues/456)) ([7e730d1](https://github.com/perminder-klair/subwave/commit/7e730d1d2f6b831b90b621bfffbe582dfcf32ae2))


### Bug Fixes

* **requests:** honest intro/ack when requested artist isn't in the library ([#455](https://github.com/perminder-klair/subwave/issues/455)) ([1c9b188](https://github.com/perminder-klair/subwave/commit/1c9b188c87a8099c24aa39bd9aa96af30134101a))
* **settings:** accept Kokoro voice ids under piper so seed personas save ([#454](https://github.com/perminder-klair/subwave/issues/454)) ([#457](https://github.com/perminder-klair/subwave/issues/457)) ([cd24673](https://github.com/perminder-klair/subwave/commit/cd2467332c25ef36ae22983b7103de679da9212c))


### Documentation

* music licensing disclaimer, FAQ, Terms page + private-station guide ([#452](https://github.com/perminder-klair/subwave/issues/452)) ([e2e48cf](https://github.com/perminder-klair/subwave/commit/e2e48cf917206f961b21241e005216adafc1bebd))

## [0.23.0](https://github.com/perminder-klair/subwave/compare/v0.22.0...v0.23.0) (2026-06-19)


### Features

* **player:** show cumulative LLM token count by the now-playing time ([#449](https://github.com/perminder-klair/subwave/issues/449)) ([b222b79](https://github.com/perminder-klair/subwave/commit/b222b7998a5c97944ebabc376af84e76475d458a))


### Bug Fixes

* **library:** show real tag status in Recently-added & Search tabs ([#448](https://github.com/perminder-klair/subwave/issues/448)) ([a9b313b](https://github.com/perminder-klair/subwave/commit/a9b313b5cba86b96d56e12089e7cc05e9bb42402))
* **listeners:** count distinct listeners behind a reverse proxy ([#445](https://github.com/perminder-klair/subwave/issues/445)) ([a16f641](https://github.com/perminder-klair/subwave/commit/a16f641c026d773112b8ca23cf04e9274432a1cf))
* **requests:** sanitize listener request text against prompt injection ([#446](https://github.com/perminder-klair/subwave/issues/446)) ([6a57792](https://github.com/perminder-klair/subwave/commit/6a577923f4e3286ceb2063d0cc8ddacdb958fb76))

## [0.22.0](https://github.com/perminder-klair/subwave/compare/v0.21.0...v0.22.0) (2026-06-18)


### Features

* **stations:** add 2618 Home Radio to the directory ([#435](https://github.com/perminder-klair/subwave/issues/435)) ([753a13e](https://github.com/perminder-klair/subwave/commit/753a13e4530fea721bd323e6ef5a79a6709a2b3a))
* **stations:** add Millennial FM ([#416](https://github.com/perminder-klair/subwave/issues/416)) ([17b9c49](https://github.com/perminder-klair/subwave/commit/17b9c4996e4b1df39cb54ce4d658725bcb4c79e7))


### Bug Fixes

* **admin:** make "Custom voice id…" selectable for cloud TTS voices ([#437](https://github.com/perminder-klair/subwave/issues/437)) ([a9618c1](https://github.com/perminder-klair/subwave/commit/a9618c150f8d8b0e7444609b0c81e6e8df324d89))
* **listeners:** dedupe Safari's double Icecast connection in counts + admin table ([#434](https://github.com/perminder-klair/subwave/issues/434)) ([24e0d49](https://github.com/perminder-klair/subwave/commit/24e0d494f2f74aa26b87ea7aa53592103ab0f075))
* **llm:** fail over on quota/usage-limit/auth errors, not just host-down ([#438](https://github.com/perminder-klair/subwave/issues/438)) ([#440](https://github.com/perminder-klair/subwave/issues/440)) ([beb4e95](https://github.com/perminder-klair/subwave/commit/beb4e95ddf3dea183f3a1f391d73f8cfe76a9070))
* **stations:** plot 2618 Home Radio + correct Millennial FM pin ([#436](https://github.com/perminder-klair/subwave/issues/436)) ([79afa90](https://github.com/perminder-klair/subwave/commit/79afa90accdb7c7609dcf11b04a0895ee62cae3a))


### Documentation

* **manual:** document locca + embeddings, link admin sections to the manual ([#433](https://github.com/perminder-klair/subwave/issues/433)) ([1fbc368](https://github.com/perminder-klair/subwave/commit/1fbc3683d843ebe8507e888e289d8cffa93771d9))
* **manual:** recommend Gemma 4 12B as the local sweet spot ([#439](https://github.com/perminder-klair/subwave/issues/439)) ([6ee69dd](https://github.com/perminder-klair/subwave/commit/6ee69dde0d498aa837de9f1b25a4a95ce2a0a2c9))

## [0.21.0](https://github.com/perminder-klair/subwave/compare/v0.20.0...v0.21.0) (2026-06-18)


### Features

* **admin:** add "Reconcile with Navidrome" to prune deleted tracks from the library ([#424](https://github.com/perminder-klair/subwave/issues/424)) ([fe50bd4](https://github.com/perminder-klair/subwave/commit/fe50bd4b5419570905cb2927d4071654a22ab9fb))
* **admin:** enrich Stats page — listener trend chart, cost, request analytics ([#427](https://github.com/perminder-klair/subwave/issues/427)) ([0652d78](https://github.com/perminder-klair/subwave/commit/0652d7841b5735247fcac9515fec9035dcf4257f))
* **dj:** cover 'latest song' + 'more like this' requests ([#428](https://github.com/perminder-klair/subwave/issues/428)) ([e418c30](https://github.com/perminder-klair/subwave/commit/e418c30d139de41d241cd7b47411ba5b2a7b1edc))
* **dj:** resolve described track requests via web search (request agent only) ([#425](https://github.com/perminder-klair/subwave/issues/425)) ([a9714dd](https://github.com/perminder-klair/subwave/commit/a9714ddf7cb70696f6f08bccaecc5c1ef800c477))
* **llm:** first-class locca provider + constrained pool picks ([#429](https://github.com/perminder-klair/subwave/issues/429)) ([9765425](https://github.com/perminder-klair/subwave/commit/9765425f41f1415a7c70964d6a2db7d11c181115))


### Refactors

* **admin:** slim Stats page — drop duplicate KPI strip + cost displays ([#431](https://github.com/perminder-klair/subwave/issues/431)) ([da3dab2](https://github.com/perminder-klair/subwave/commit/da3dab29bd00001bf71dc28382ed1b9cffa58621))

## [0.20.0](https://github.com/perminder-klair/subwave/compare/v0.19.0...v0.20.0) (2026-06-17)


### Features

* **admin:** fold Archives/Webhooks/Backup into Settings + tighten app links ([#420](https://github.com/perminder-klair/subwave/issues/420)) ([92695df](https://github.com/perminder-klair/subwave/commit/92695df82de73272103e7a057454a7f7f91f46af))


### Bug Fixes

* **ui:** render on-air timestamps in the station timezone, not the viewer's ([#418](https://github.com/perminder-klair/subwave/issues/418)) ([#421](https://github.com/perminder-klair/subwave/issues/421)) ([bbb6081](https://github.com/perminder-klair/subwave/commit/bbb6081768111e65938f46772110770dae59bf5d))


### Refactors

* **llm:** split sdk.ts into internal/** modules with data-driven provider capabilities ([#414](https://github.com/perminder-klair/subwave/issues/414)) ([3fba6bf](https://github.com/perminder-klair/subwave/commit/3fba6bf9591627da24011be1c869212874c1ba3f))

## [0.19.0](https://github.com/perminder-klair/subwave/compare/v0.18.0...v0.19.0) (2026-06-16)


### Features

* **admin:** add Manual link to bottom of admin sidebar ([#408](https://github.com/perminder-klair/subwave/issues/408)) ([1b7b9d1](https://github.com/perminder-klair/subwave/commit/1b7b9d13f5227b358d5ae4e257c457e24df60f74))
* **admin:** backup/restore station config + tag DB to a zip ([#410](https://github.com/perminder-klair/subwave/issues/410)) ([26b2ca0](https://github.com/perminder-klair/subwave/commit/26b2ca0142bc6d373fdc3b5b41ad645b37f923cf))
* **player:** show per-track genre/BPM/key/mood strip in now-playing ([#401](https://github.com/perminder-klair/subwave/issues/401)) ([bfbe763](https://github.com/perminder-klair/subwave/commit/bfbe7632eb2c7f67295773c02e1760cf29882cdd))


### Bug Fixes

* **broadcast:** bump MP3 stream 128 → 192 kbps ([#406](https://github.com/perminder-klair/subwave/issues/406)) ([6b2260a](https://github.com/perminder-klair/subwave/commit/6b2260a306cc44d2fdbd9ed7776a64f8cbd69259))
* **controller:** fuzzy-resolve requested artists + log near-misses ([#403](https://github.com/perminder-klair/subwave/issues/403)) ([6cacc02](https://github.com/perminder-klair/subwave/commit/6cacc029ccfb23cf01f41995d35d67f9b3912ef7))
* **llm:** reliable DJ picker across providers — native-first output, thinking-safe forced tools, SDK bump ([#407](https://github.com/perminder-klair/subwave/issues/407)) ([fcf94b0](https://github.com/perminder-klair/subwave/commit/fcf94b0100538d69d365fb5d2d59ceeba9a89d78))
* **release:** bump embedded CLI_VERSION via release-please generic updater ([#400](https://github.com/perminder-klair/subwave/issues/400)) ([0a5c51e](https://github.com/perminder-klair/subwave/commit/0a5c51e8419505bf1677b983afa76867665ce47d))


### Documentation

* **readme:** embed showreel video ([#409](https://github.com/perminder-klair/subwave/issues/409)) ([5ce070c](https://github.com/perminder-klair/subwave/commit/5ce070cefe5be689080e419003e9731060bfb678))

## [0.18.0](https://github.com/perminder-klair/subwave/compare/v0.17.0...v0.18.0) (2026-06-14)


### Features

* **tts-heavy:** bake CLAP + Demucs into the published image ([#393](https://github.com/perminder-klair/subwave/issues/393)) ([#395](https://github.com/perminder-klair/subwave/issues/395)) ([22f3dc8](https://github.com/perminder-klair/subwave/commit/22f3dc8f6a7ca256fdfb9b05100e348713478bba))

## [0.17.0](https://github.com/perminder-klair/subwave/compare/v0.16.0...v0.17.0) (2026-06-14)


### Features

* **admin:** anchor the dash latency redline to the DJ-agent deadline ([#392](https://github.com/perminder-klair/subwave/issues/392)) ([b110954](https://github.com/perminder-klair/subwave/commit/b1109547b6d4e1b641866c49329dfede2825d225))
* **admin:** show listener requests + DJ responses on dashboard ([#386](https://github.com/perminder-klair/subwave/issues/386)) ([95fb395](https://github.com/perminder-klair/subwave/commit/95fb39504ba71d24a83031c81647e41a16c4d159))
* **app:** show Discover stations on first-load onboarding ([#389](https://github.com/perminder-klair/subwave/issues/389)) ([dde8d9b](https://github.com/perminder-klair/subwave/commit/dde8d9b22c8af6858ce9af2993408f9f912fbff4))
* **web:** app store links on the landing Coda CTA ([#387](https://github.com/perminder-klair/subwave/issues/387)) ([d163796](https://github.com/perminder-klair/subwave/commit/d163796b1ce9fd1b30393d8be6ab776c55bc2d6c))
* **web:** showcase the Library Observatory on the landing page ([#385](https://github.com/perminder-klair/subwave/issues/385)) ([f9e5f2c](https://github.com/perminder-klair/subwave/commit/f9e5f2c7f26b1a1d9ba4ca697ee466a09a85cae2))
* **web:** station health strip on the admin dash header ([#388](https://github.com/perminder-klair/subwave/issues/388)) ([de5b071](https://github.com/perminder-klair/subwave/commit/de5b071a39c4969144ee5a21a0e20a6cc78382c2))


### Bug Fixes

* **broadcast:** fix crossfade buffer/fade mismatch causing gaps ([b0eb5b7](https://github.com/perminder-klair/subwave/commit/b0eb5b7fe9af05a7813ef346bdb191123f5b930b))
* **broadcast:** fix crossfade buffer/fade mismatch causing gaps ([579915a](https://github.com/perminder-klair/subwave/commit/579915a3d8f88e184f3667d0b95b1f7f382de9ea))

## [0.16.0](https://github.com/perminder-klair/subwave/compare/v0.15.0...v0.16.0) (2026-06-13)


### Features

* **analysis:** richer acoustic analysis (phases 1–6) ([#372](https://github.com/perminder-klair/subwave/issues/372)) ([300d0de](https://github.com/perminder-klair/subwave/commit/300d0deae43905fabc136e1d1588f9410ebdf6d5))
* **app:** browse community stations in the Discover list ([#375](https://github.com/perminder-klair/subwave/issues/375)) ([f718390](https://github.com/perminder-klair/subwave/commit/f71839037dd1fc8829f5db8b8f11e9f868a9c159))
* **app:** glassy frosted transport bar ([#376](https://github.com/perminder-klair/subwave/issues/376)) ([ab33346](https://github.com/perminder-klair/subwave/commit/ab33346e1937bd8f309389eb479155a60051d5fb))
* **observatory:** Library Observatory — data-art view of the DJ's library ([#373](https://github.com/perminder-klair/subwave/issues/373)) ([eb194e8](https://github.com/perminder-klair/subwave/commit/eb194e80ccf1e95d0dad854c9da73bc2fb6eed96))
* **web:** station tabs on the landing demo player ([#342](https://github.com/perminder-klair/subwave/issues/342)) ([defdecc](https://github.com/perminder-klair/subwave/commit/defdeccd4e8fd5144d6cfe55d875d58bddc8d445))


### Bug Fixes

* **broadcast:** soften heavy voice duck from 15% to 22% ([#382](https://github.com/perminder-klair/subwave/issues/382)) ([fcb025b](https://github.com/perminder-klair/subwave/commit/fcb025b0ebfc0cbc95368d1dcf4825ae98943a52))


### Documentation

* **app:** mark iOS app live on the App Store ([#374](https://github.com/perminder-klair/subwave/issues/374)) ([d502cd9](https://github.com/perminder-klair/subwave/commit/d502cd9483de9b1a333989d953d849f0867f6a80))
* **skills:** capture the live-app version-bump rule ([#379](https://github.com/perminder-klair/subwave/issues/379)) ([884bda7](https://github.com/perminder-klair/subwave/commit/884bda7df4fa289d3ea19461430bb3a5651c153b))
* **skills:** update app release skills for live store status ([#377](https://github.com/perminder-klair/subwave/issues/377)) ([e6fae20](https://github.com/perminder-klair/subwave/commit/e6fae2077ee58efcc3ffb76f0bdaf1854a0cb043))

## [0.15.0](https://github.com/perminder-klair/subwave/compare/v0.14.0...v0.15.0) (2026-06-12)


### Features

* **app:** dock player bar across all screens + slim live now-playing ([#366](https://github.com/perminder-klair/subwave/issues/366)) ([f330155](https://github.com/perminder-klair/subwave/commit/f3301554f36b153e6e0d9c4435531848145dc92c))
* **library:** CLAP capability warning + fix analyzer download hang ([#367](https://github.com/perminder-klair/subwave/issues/367)) ([7afdf95](https://github.com/perminder-klair/subwave/commit/7afdf95dfb5d10a38db97a1205190db1b336f3f0))
* **library:** simplify tagging panel + structured live tagger progress ([#363](https://github.com/perminder-klair/subwave/issues/363)) ([8decd10](https://github.com/perminder-klair/subwave/commit/8decd10214fdd6876e8e66777b509e316934c9e0))


### Documentation

* **web:** announce mobile apps live + copy cleanup ([#364](https://github.com/perminder-klair/subwave/issues/364)) ([60ddd5a](https://github.com/perminder-klair/subwave/commit/60ddd5afeea83f7a0a71138d40089f72bc88aa7e))

## [0.14.0](https://github.com/perminder-klair/subwave/compare/v0.13.0...v0.14.0) (2026-06-12)


### Features

* **admin:** station timezone setting driving the DJ clock ([#357](https://github.com/perminder-klair/subwave/issues/357)) ([dcabaf0](https://github.com/perminder-klair/subwave/commit/dcabaf0a1cf47ede174a9220c7e2de09fffd889e)), closes [#353](https://github.com/perminder-klair/subwave/issues/353)
* **app:** production-readiness — resilience UX, OTA, store config + docs ([#345](https://github.com/perminder-klair/subwave/issues/345)) ([3622940](https://github.com/perminder-klair/subwave/commit/3622940e024c43e935870806cc48d2935793c3cc))
* **controller:** operator-configurable DJ-agent deadline (default 45s) ([#354](https://github.com/perminder-klair/subwave/issues/354)) ([3ee80b8](https://github.com/perminder-klair/subwave/commit/3ee80b83b3978ed5ceb4501685af4b33f9bee5da))
* **dj:** per-persona on-air language + language-aware requests ([#350](https://github.com/perminder-klair/subwave/issues/350)) ([81cc896](https://github.com/perminder-klair/subwave/commit/81cc8965b1aac0744aa893bd5d2bc54cd99f4f3b))
* journey-steered agent picks + admin toggle for sounds-like analysis ([#351](https://github.com/perminder-klair/subwave/issues/351)) ([da779c1](https://github.com/perminder-klair/subwave/commit/da779c1e1def5be27574217ffac07f76f18795bd))
* **library:** manual mood/energy tagging for tracks and albums ([#336](https://github.com/perminder-klair/subwave/issues/336)) ([#355](https://github.com/perminder-klair/subwave/issues/355)) ([d5b10ac](https://github.com/perminder-klair/subwave/commit/d5b10ac64de6377c216d702450c131e45b434c53))
* parallel dual-LLM library tagging + num_ctx debug visibility ([#356](https://github.com/perminder-klair/subwave/issues/356)) ([64bb56f](https://github.com/perminder-klair/subwave/commit/64bb56fc1daa8ab0755436cab46650791fe236f7))
* true-audio (CLAP) embeddings + sonic journeys ([#337](https://github.com/perminder-klair/subwave/issues/337)) ([6b427f8](https://github.com/perminder-klair/subwave/commit/6b427f8251aac5fa0c0f7ee211c91034d51fad8c))


### Bug Fixes

* **controller:** enforce agent deadline + circuit-break failing agent picks ([#352](https://github.com/perminder-klair/subwave/issues/352)) ([5553606](https://github.com/perminder-klair/subwave/commit/5553606d9c0fa7d285a3c52a4e2c625ed0756e2a))
* **web:** restore Select dropdown height clamp under Tailwind v4 ([#360](https://github.com/perminder-klair/subwave/issues/360)) ([c4a9255](https://github.com/perminder-klair/subwave/commit/c4a92557161b340f1e5ece824eaad5637db8f1d9))
* **web:** tune out abandoned player tabs + back off reconnects ([#348](https://github.com/perminder-klair/subwave/issues/348)) ([f848fe3](https://github.com/perminder-klair/subwave/commit/f848fe367fd849da8ff09ef2c97167999dd40afb))


### Documentation

* add Discord invite to README and landing footer ([#347](https://github.com/perminder-klair/subwave/issues/347)) ([44a5796](https://github.com/perminder-klair/subwave/commit/44a5796e3c24f979aa3420a789339df3e9881d83))

## [0.13.0](https://github.com/perminder-klair/subwave/compare/v0.12.0...v0.13.0) (2026-06-10)


### Features

* **app:** native iOS/Android player app (Expo + React Native) ([#331](https://github.com/perminder-klair/subwave/issues/331)) ([e7e2db8](https://github.com/perminder-klair/subwave/commit/e7e2db84a327fae80eda83f8561224a2c33f9bd4))
* **picker:** add OpenSubsonic sonicSimilarity as an optional track source ([#332](https://github.com/perminder-klair/subwave/issues/332)) ([483116b](https://github.com/perminder-klair/subwave/commit/483116b24ddbdce46b540d3ff813e19fdd39932a))


### Bug Fixes

* **controller:** keep show brief in picker prompts + drop no-op KNN callback in tagger ([#338](https://github.com/perminder-klair/subwave/issues/338)) ([ef11882](https://github.com/perminder-klair/subwave/commit/ef1188251acb17f37bbc7df261fed992d7ff4047))


### Performance

* reduce re-renders, cache hot paths, trim stream overhead ([#339](https://github.com/perminder-klair/subwave/issues/339)) ([36aacc0](https://github.com/perminder-klair/subwave/commit/36aacc0972b4336f217bcf049ac526049b52b5ab))

## [0.12.0](https://github.com/perminder-klair/subwave/compare/v0.11.0...v0.12.0) (2026-06-08)


### Features

* **llm:** primary→fallback LLM with automatic failover ([#326](https://github.com/perminder-klair/subwave/issues/326)) ([27f6521](https://github.com/perminder-klair/subwave/commit/27f6521db57d1e5088940a25728324779be0d744))
* **stations:** add RoboRadio + The Ninth House ([#321](https://github.com/perminder-klair/subwave/issues/321), [#322](https://github.com/perminder-klair/subwave/issues/322)) ([#324](https://github.com/perminder-klair/subwave/issues/324)) ([3226cd2](https://github.com/perminder-klair/subwave/commit/3226cd2497c3a8df5711b9ddb51c1a66c6f78c52))
* **web:** live listener connections table in admin ([#318](https://github.com/perminder-klair/subwave/issues/318)) ([#328](https://github.com/perminder-klair/subwave/issues/328)) ([06326a9](https://github.com/perminder-klair/subwave/commit/06326a9f93e425e844a23e39b09babb8f41bc73b))


### Bug Fixes

* **controller:** probe-based embedding dim + clearer preflight errors ([#319](https://github.com/perminder-klair/subwave/issues/319)) ([#327](https://github.com/perminder-klair/subwave/issues/327)) ([fb789ba](https://github.com/perminder-klair/subwave/commit/fb789baf71ea6b8ba9e1e7de583fce40a1dd38a8))
* **controller:** salvage failed tag batches + prune orphaned library rows ([#323](https://github.com/perminder-klair/subwave/issues/323)) ([#325](https://github.com/perminder-klair/subwave/issues/325)) ([648d3bb](https://github.com/perminder-klair/subwave/commit/648d3bb9e3189d03ca4ed5876c43204c5f82f336))

## [0.11.0](https://github.com/perminder-klair/subwave/compare/v0.10.0...v0.11.0) (2026-06-06)


### Features

* **skills:** editable built-in skills + swappable news feed ([#313](https://github.com/perminder-klair/subwave/issues/313)) ([f654e43](https://github.com/perminder-klair/subwave/commit/f654e4335983f0785cf65e0530ea673dceccdd07))
* **stations:** no-fork station submissions via issue form ([#296](https://github.com/perminder-klair/subwave/issues/296)) ([#311](https://github.com/perminder-klair/subwave/issues/311)) ([8376a5d](https://github.com/perminder-klair/subwave/commit/8376a5dc23339e311b956b7c4e379bda2d06b589))
* **web:** redesign library page + fix tag-library reseed ([#307](https://github.com/perminder-klair/subwave/issues/307)) ([#315](https://github.com/perminder-klair/subwave/issues/315)) ([d7062dc](https://github.com/perminder-klair/subwave/commit/d7062dc14e3742f7edcebca9e3c460f281410ea7))


### Bug Fixes

* **controller:** stop DJ voice segments overlapping ([#310](https://github.com/perminder-klair/subwave/issues/310)) ([#312](https://github.com/perminder-klair/subwave/issues/312)) ([938c6f5](https://github.com/perminder-klair/subwave/commit/938c6f51d11aab0e82fdf02887271af0266db4a3))
* **web:** widen session-chat kind column to fit longest label ([#309](https://github.com/perminder-klair/subwave/issues/309)) ([9deaaf3](https://github.com/perminder-klair/subwave/commit/9deaaf3edc1288514651d230d03124ac625c60d5))

## [0.10.0](https://github.com/perminder-klair/subwave/compare/v0.9.0...v0.10.0) (2026-06-05)


### Features

* **web:** /stations community directory with live now-playing world map ([#290](https://github.com/perminder-klair/subwave/issues/290)) ([c7e7296](https://github.com/perminder-klair/subwave/commit/c7e72961a4a3a2d5a51219c2f71083bd8e0f245d))
* **web:** render /stations map as dotted continent silhouette ([#295](https://github.com/perminder-klair/subwave/issues/295)) ([0c2bd0e](https://github.com/perminder-klair/subwave/commit/0c2bd0e1f47f3b3ac3900ed2921a444bde8bdffb))


### Bug Fixes

* **cli:** sync embedded CLI_VERSION to package version (0.9.0) ([#305](https://github.com/perminder-klair/subwave/issues/305)) ([dd01016](https://github.com/perminder-klair/subwave/commit/dd0101652cc8d2f2f1bc9c10c6435a8d0c70ba7f))
* **controller:** emit picker output via done-tool on non-Ollama providers ([#301](https://github.com/perminder-klair/subwave/issues/301)) ([50a9d8b](https://github.com/perminder-klair/subwave/commit/50a9d8be62f25f19df5b8fb0824931b761cfe962))
* **controller:** relax picker recency for small libraries ([#299](https://github.com/perminder-klair/subwave/issues/299)) ([00bfb93](https://github.com/perminder-klair/subwave/commit/00bfb93f59366cfdb3d1452905142ef6ff828443))
* **controller:** set Ollama num_ctx so the DJ agent stops truncating its prompt ([#293](https://github.com/perminder-klair/subwave/issues/293)) ([d61bf14](https://github.com/perminder-klair/subwave/commit/d61bf143ea342e3c091f6ce9d0d6d29f4d604ebb)), closes [#291](https://github.com/perminder-klair/subwave/issues/291)
* **tts-heavy:** stop baking models at build, persist HF cache across recreates ([#294](https://github.com/perminder-klair/subwave/issues/294)) ([bde0ce7](https://github.com/perminder-klair/subwave/commit/bde0ce7b4a90dc0f8fc072aec76db1066179019f))
* **web:** disable PWA service worker in dev ([#304](https://github.com/perminder-klair/subwave/issues/304)) ([27b1b7e](https://github.com/perminder-klair/subwave/commit/27b1b7e7496b650313e6ddcf0862736ec8a21456))
* **web:** make visualizer & volume usable on iOS Safari ([#298](https://github.com/perminder-klair/subwave/issues/298)) ([#302](https://github.com/perminder-klair/subwave/issues/302)) ([131934c](https://github.com/perminder-klair/subwave/commit/131934cda9c4344c1aabf60b7ffee22a203d3b5f))
* **web:** shrink & lighten the mobile topbar's second line ([#292](https://github.com/perminder-klair/subwave/issues/292)) ([f785f1c](https://github.com/perminder-klair/subwave/commit/f785f1c58239e8f9243bad857c92990a355971bb))


### Documentation

* **web:** add /news dispatch announcing the stations directory ([#297](https://github.com/perminder-klair/subwave/issues/297)) ([48abb38](https://github.com/perminder-klair/subwave/commit/48abb3849ca01356ee69054161d2f1e5b15df390))

## [0.9.0](https://github.com/perminder-klair/subwave/compare/v0.8.0...v0.9.0) (2026-06-03)


### Features

* **web:** redesign player footer as a console deck with live signal meter ([#281](https://github.com/perminder-klair/subwave/issues/281)) ([2d07fd2](https://github.com/perminder-klair/subwave/commit/2d07fd27c89c5fcff70af7ebcfe28b821c064b35))

## [0.8.0](https://github.com/perminder-klair/subwave/compare/v0.7.0...v0.8.0) (2026-06-03)


### Features

* **web:** animated link component for landing, nav & news ([#274](https://github.com/perminder-klair/subwave/issues/274)) ([74b7ef6](https://github.com/perminder-klair/subwave/commit/74b7ef661b62289544eace3425e5a970f336ff79))
* **web:** reactive cover art — hover glitch, art-derived ambient wash ([#276](https://github.com/perminder-klair/subwave/issues/276)) ([2bad515](https://github.com/perminder-klair/subwave/commit/2bad515bd6bb4deabebaeebbf8cdeed84bf687e7))
* **web:** redesign request drawer as an on-air request slip ([#275](https://github.com/perminder-klair/subwave/issues/275)) ([70803d8](https://github.com/perminder-klair/subwave/commit/70803d83777968c8396f9a094f5a446bca5a9810))


### Bug Fixes

* **controller:** keep station archive recordings out of the library & DJ ([#277](https://github.com/perminder-klair/subwave/issues/277)) ([bdf0665](https://github.com/perminder-klair/subwave/commit/bdf0665cb80e40732fb2980593b9c24203ce506c)), closes [#273](https://github.com/perminder-klair/subwave/issues/273)
* **web:** personalise homepage link-preview with the operator's station name ([#272](https://github.com/perminder-klair/subwave/issues/272)) ([#278](https://github.com/perminder-klair/subwave/issues/278)) ([4e83988](https://github.com/perminder-klair/subwave/commit/4e83988d70018eb20e57fc9daff62f482bf23c37))

## [0.7.0](https://github.com/perminder-klair/subwave/compare/v0.6.0...v0.7.0) (2026-06-02)


### Features

* **web:** add 'The Stack' landing section on swappable LLMs, TTS & voice cloning ([#260](https://github.com/perminder-klair/subwave/issues/260)) ([f4c94d1](https://github.com/perminder-klair/subwave/commit/f4c94d14d991227b58ae5bbbfa309fd312a5ab4f))
* **web:** add payload & recipe examples to the webhooks admin page ([#266](https://github.com/perminder-klair/subwave/issues/266)) ([106a23c](https://github.com/perminder-klair/subwave/commit/106a23c29d2f776e7edc4e85aa9e41a71be46031))
* **web:** make admin header Listen button open /listen in a new tab ([#263](https://github.com/perminder-klair/subwave/issues/263)) ([0efd06b](https://github.com/perminder-klair/subwave/commit/0efd06bc7bf0bc967cf4e6fe8149e988a749b7fd))
* **web:** punch up landing feature strip with real capabilities ([#258](https://github.com/perminder-klair/subwave/issues/258)) ([ead5450](https://github.com/perminder-klair/subwave/commit/ead54503d420bd3caf1644e6cf0b79e60d715d84))
* **web:** render admin/debug DJ context as a human-friendly summary ([#265](https://github.com/perminder-klair/subwave/issues/265)) ([aaf462f](https://github.com/perminder-klair/subwave/commit/aaf462f0a3b501f17dc831006bc52ce28f5a6b55))


### Bug Fixes

* **controller:** give picker agent the current track id so similarSongs/tracksLikeThis stop failing ([#267](https://github.com/perminder-klair/subwave/issues/267)) ([d33cd6e](https://github.com/perminder-klair/subwave/commit/d33cd6ef9e1fbea119381638711253aebabfd772))
* **controller:** stop DJ tools returning empty for titles & vibe queries ([#268](https://github.com/perminder-klair/subwave/issues/268)) ([2411337](https://github.com/perminder-klair/subwave/commit/24113372af09d105a281c92c6527aadb54ff78ba))
* **docker:** retry controller model/binary downloads to survive transient HF/GitHub 5xx ([#257](https://github.com/perminder-klair/subwave/issues/257)) ([db66817](https://github.com/perminder-klair/subwave/commit/db6681708b787f231b8c292fc1c66d64ac695ac2))
* **web:** authenticate admin archive downloads ([#264](https://github.com/perminder-klair/subwave/issues/264)) ([683ff1d](https://github.com/perminder-klair/subwave/commit/683ff1de8b7a24fe0e95b2ca60d5e742f6367a52))
* **web:** keep masthead nav on one row on mobile ([#261](https://github.com/perminder-klair/subwave/issues/261)) ([0f130e2](https://github.com/perminder-klair/subwave/commit/0f130e286b4555faca1ce77a77fddf3dee0c69cc))

## [0.6.0](https://github.com/perminder-klair/subwave/compare/v0.5.0...v0.6.0) (2026-06-02)


### Features

* **web:** Fraunces player wordmark + article-head CTAs ([#254](https://github.com/perminder-klair/subwave/issues/254)) ([d075bdd](https://github.com/perminder-klair/subwave/commit/d075bdd05b9e21ffe0674ea78c610ec13ae79d15))
* **web:** full library re-scan + advanced passes in admin ([#248](https://github.com/perminder-klair/subwave/issues/248)) ([830327f](https://github.com/perminder-klair/subwave/commit/830327f45d2d1ae094abe7cd670452272acc6f70))
* **web:** refine player header, track meta, and DJ booth text ([#249](https://github.com/perminder-klair/subwave/issues/249)) ([9cfd947](https://github.com/perminder-klair/subwave/commit/9cfd9478cf352603c9c6bb1cadf0cdb022d4171c))
* **web:** switch type to Fraunces + Plus Jakarta Sans for a softer, premium feel ([#252](https://github.com/perminder-klair/subwave/issues/252)) ([1be1f9d](https://github.com/perminder-klair/subwave/commit/1be1f9d2ce1548133323f2fefc7c2fb4e6e99e58))


### Bug Fixes

* **web:** make all public pages SEO-friendly ([#251](https://github.com/perminder-klair/subwave/issues/251)) ([9afbdab](https://github.com/perminder-klair/subwave/commit/9afbdabf6eec4b3d829f7e0ed9dceea43902465a))


### Documentation

* **web:** remove Architecture section from README ([#253](https://github.com/perminder-klair/subwave/issues/253)) ([76461bd](https://github.com/perminder-klair/subwave/commit/76461bd2ae998771aa0a559d96745a58837fcfde))

## [0.5.0](https://github.com/perminder-klair/subwave/compare/v0.4.0...v0.5.0) (2026-06-01)


### Features

* **broadcast:** make the Opus mount optional + graceful client fallback ([#236](https://github.com/perminder-klair/subwave/issues/236)) ([a763c52](https://github.com/perminder-klair/subwave/commit/a763c52c7f66a8e9bf13ec78fdc76d3ff900a145))
* **web:** add Re-seed embeddings button to admin Library tab ([#239](https://github.com/perminder-klair/subwave/issues/239)) ([710fd30](https://github.com/perminder-klair/subwave/commit/710fd30484bbcb75b6cd7972d23087f1903a21d9)), closes [#237](https://github.com/perminder-klair/subwave/issues/237)
* **web:** show 'engine off' on acoustic analysis meter when no DSP backend ([#235](https://github.com/perminder-klair/subwave/issues/235)) ([9751fc5](https://github.com/perminder-klair/subwave/commit/9751fc52412365c7e43a9542956b3af1925bc0ce))


### Bug Fixes

* **cli:** point TUI download at a real release tag ([#242](https://github.com/perminder-klair/subwave/issues/242)) ([67e4c68](https://github.com/perminder-klair/subwave/commit/67e4c68db00c1541c37306b4a8ff813145ff475b))
* **tts:** make PocketTTS voice cloning work + surface when it can't ([#238](https://github.com/perminder-klair/subwave/issues/238)) ([#240](https://github.com/perminder-klair/subwave/issues/240)) ([2ebbec8](https://github.com/perminder-klair/subwave/commit/2ebbec8c9ff0b2c1789d52545ec7707dcb31e559))
* **web:** order news newest-first with human-friendly dates ([#241](https://github.com/perminder-klair/subwave/issues/241)) ([9a62423](https://github.com/perminder-klair/subwave/commit/9a6242350922ad876f0532cb883688e2be11be76))


### Documentation

* **claude:** trim CLAUDE.md under the 40k perf threshold ([#243](https://github.com/perminder-klair/subwave/issues/243)) ([79869a2](https://github.com/perminder-klair/subwave/commit/79869a238b72aedfccd1124a65a6f6890cc1c153))

## [0.4.0](https://github.com/perminder-klair/subwave/compare/v0.3.0...v0.4.0) (2026-06-01)


### Features

* AI DJ capabilities — daypart energy, cross-hour memory, DJ mode + track analysis ([#216](https://github.com/perminder-klair/subwave/issues/216)) ([#228](https://github.com/perminder-klair/subwave/issues/228)) ([ba79a53](https://github.com/perminder-klair/subwave/commit/ba79a5398c890f5e4d10bfdde278347cf9fa62d7))
* **tts:** per-persona custom Piper voices via drop-in .onnx files ([#232](https://github.com/perminder-klair/subwave/issues/232)) ([865c3e9](https://github.com/perminder-klair/subwave/commit/865c3e9c95ea025ec20a5baabdd293e1e8e9bf77)), closes [#230](https://github.com/perminder-klair/subwave/issues/230)


### Bug Fixes

* **web:** allow saving PocketTTS personas with a cloned .wav voice ([#231](https://github.com/perminder-klair/subwave/issues/231)) ([51a2423](https://github.com/perminder-klair/subwave/commit/51a242369b093636a60c4c2e6ec6e422e5c5b969))

## [0.3.0](https://github.com/perminder-klair/subwave/compare/v0.2.0...v0.3.0) (2026-05-31)


### Features

* **web:** add news "Dispatches" page with markdown articles ([#223](https://github.com/perminder-klair/subwave/issues/223)) ([4a221f0](https://github.com/perminder-klair/subwave/commit/4a221f085d40a0de88617116f6898ff79925659b))


### Bug Fixes

* **broadcast:** fatten Icecast burst + queue buffers to cut mobile stalls ([#224](https://github.com/perminder-klair/subwave/issues/224)) ([e421fe4](https://github.com/perminder-klair/subwave/commit/e421fe433f761b8725033babee489817abf86144))

## [0.2.0](https://github.com/perminder-klair/subwave/compare/v0.1.30...v0.2.0) (2026-05-31)


### Features

* **cli:** subwave uninstall + version-mismatch warning ([#211](https://github.com/perminder-klair/subwave/issues/211)) ([f8dd506](https://github.com/perminder-klair/subwave/commit/f8dd5062952fd8fe000d9ec88684636cb5e85c9b))
* **skills:** operator-pluggable custom skills via state/skills ([#210](https://github.com/perminder-klair/subwave/issues/210)) ([dc193f3](https://github.com/perminder-klair/subwave/commit/dc193f3171c3676c49974bd30f496db2835fbab8))
* **tts:** shared voice folder + PocketTTS cloning + scrollable voice select ([#213](https://github.com/perminder-klair/subwave/issues/213)) ([#217](https://github.com/perminder-klair/subwave/issues/217)) ([c4dcac4](https://github.com/perminder-klair/subwave/commit/c4dcac47ecbd22233c77f467604946489c00f0cf))
* **web:** prominent setup guide for uninstalled heavy TTS engines ([#220](https://github.com/perminder-klair/subwave/issues/220)) ([d8a3b60](https://github.com/perminder-klair/subwave/commit/d8a3b6083623d4b387aa9f5718bc389cee185d9b))
* **web:** reorder admin settings sidebar with Station first ([#219](https://github.com/perminder-klair/subwave/issues/219)) ([75ae565](https://github.com/perminder-klair/subwave/commit/75ae565c72f986401122f0c814aef38118eecdb3))


### Bug Fixes

* **setup:** auto-detect host timezone on fresh installs ([#205](https://github.com/perminder-klair/subwave/issues/205)) ([#214](https://github.com/perminder-klair/subwave/issues/214)) ([96defbd](https://github.com/perminder-klair/subwave/commit/96defbdadf37380244aa2e1f05d0c76906a68095))
* **web:** keep Firefox on MP3 mount (Opus goes silent on track change) ([#215](https://github.com/perminder-klair/subwave/issues/215)) ([8fdb0c9](https://github.com/perminder-klair/subwave/commit/8fdb0c93b5b9410840730b25846dd389d3d66e3b)), closes [#212](https://github.com/perminder-klair/subwave/issues/212)


### Documentation

* **skill:** add back-merge step to subwave-release-pr skill ([#209](https://github.com/perminder-klair/subwave/issues/209)) ([11030ba](https://github.com/perminder-klair/subwave/commit/11030ba043a1c73deca45d06f6fd09858221f2f3))

## [0.1.30](https://github.com/perminder-klair/subwave/compare/v0.1.29...v0.1.30) (2026-05-29)


### Bug Fixes

* macOS curl|sh installer hang + publish multi-arch (arm64) images ([#206](https://github.com/perminder-klair/subwave/issues/206)) ([e782ca0](https://github.com/perminder-klair/subwave/commit/e782ca0058df53b02dd54fcb29e1ebed99dbc047))
* **web:** split bundled command copy boxes, strip box comments ([#204](https://github.com/perminder-klair/subwave/issues/204)) ([02531af](https://github.com/perminder-klair/subwave/commit/02531af41f17825dadd559e63c3a5fc7d2d301e2))
* **web:** tighten landing hero spacing, single-rule credits strip ([#203](https://github.com/perminder-klair/subwave/issues/203)) ([da03123](https://github.com/perminder-klair/subwave/commit/da031236acaa520fe8f1d4a389a9cc3a39df75cc))

## [0.1.29](https://github.com/perminder-klair/subwave/compare/v0.1.28...v0.1.29) (2026-05-28)


### Bug Fixes

* **controller:** dj-agent recovery returns valid ids + pick.rejected observability ([#199](https://github.com/perminder-klair/subwave/issues/199)) ([ff4c22e](https://github.com/perminder-klair/subwave/commit/ff4c22e152088e380914bdabb311c93ab578bafb))
* **web:** drop dead T theme shortcut, document 4 → Schedule in player help ([#198](https://github.com/perminder-klair/subwave/issues/198)) ([c7df977](https://github.com/perminder-klair/subwave/commit/c7df9776b665d3e36d221921aea51d3f3675f121))


### Documentation

* **web:** thin em-dash density in manual and setup pages ([#200](https://github.com/perminder-klair/subwave/issues/200)) ([34b3b78](https://github.com/perminder-klair/subwave/commit/34b3b782a5789c7f0c3a8ce98a1ad1c1c0701419))

## [0.1.28](https://github.com/perminder-klair/subwave/compare/v0.1.27...v0.1.28) (2026-05-28)


### Features

* **personas:** Generate button — random DiceBear avatar in admin ([#186](https://github.com/perminder-klair/subwave/issues/186)) ([53373ca](https://github.com/perminder-klair/subwave/commit/53373ca66e1090d2aed16910cc4a1888e16bf910))
* **web:** per-listener theme switcher in player + admin headers ([#188](https://github.com/perminder-klair/subwave/issues/188)) ([22cc7d9](https://github.com/perminder-klair/subwave/commit/22cc7d9b436a6c1f9ecc55afc8721b836b6e2098))
* **web:** show station time and location on Schedule tab ([#187](https://github.com/perminder-klair/subwave/issues/187)) ([5a4ca33](https://github.com/perminder-klair/subwave/commit/5a4ca330e69a6f7f680a91b61221cf02b949165b))


### Bug Fixes

* **controller:** air DJ intros/links when their track starts, not one early ([#189](https://github.com/perminder-klair/subwave/issues/189)) ([#191](https://github.com/perminder-klair/subwave/issues/191)) ([63055f2](https://github.com/perminder-klair/subwave/commit/63055f200794c1deb3feadbfc0c40ee25d41001e))
* **web:** admin UI polish — Library default tab + tagger strip, Dash & Personas layout ([#195](https://github.com/perminder-klair/subwave/issues/195)) ([bbe69c8](https://github.com/perminder-klair/subwave/commit/bbe69c8efa011548b0dc8cd2663442c27f479b7b))
* **web:** compress persona avatar to WebP so normal images upload ([#190](https://github.com/perminder-klair/subwave/issues/190)) ([b433a1a](https://github.com/perminder-klair/subwave/commit/b433a1a94f25a5ea747bd6fc9f8e3f3f2ce84d68))
* **web:** drop 'newsprint v3' line from admin console footer ([#196](https://github.com/perminder-klair/subwave/issues/196)) ([41159ae](https://github.com/perminder-klair/subwave/commit/41159aee2f1ec860f74173c9246e7ed44ab8ab32))
* **web:** theme picker opacity + schedule time/location in autonomous mode ([#194](https://github.com/perminder-klair/subwave/issues/194)) ([e7fce92](https://github.com/perminder-klair/subwave/commit/e7fce9244ffa476c2879b9567dcdcff1c454bbc7))

## [0.1.27](https://github.com/perminder-klair/subwave/compare/v0.1.26...v0.1.27) (2026-05-28)


### Features

* **controller:** support imperial weather units ([6fb24e2](https://github.com/perminder-klair/subwave/commit/6fb24e243c3ea05609a8566cdebfc82174e16239)), closes [#173](https://github.com/perminder-klair/subwave/issues/173)
* **controller:** support imperial weather units (closes [#173](https://github.com/perminder-klair/subwave/issues/173)) ([efba9dc](https://github.com/perminder-klair/subwave/commit/efba9dcaab371592033c791011c2635c5707c3f0))
* **personas+player:** persona avatars + listener Schedule drawer ([a219fd9](https://github.com/perminder-klair/subwave/commit/a219fd9e7f6df6104ae71471dba71f821a4a924a))
* **personas+player:** persona avatars + listener Schedule drawer ([40701a2](https://github.com/perminder-klair/subwave/commit/40701a24f11768f0d7a1c2eb2ea1543710234608))
* **player:** per-show theme override + manual page ([3ff52bb](https://github.com/perminder-klair/subwave/commit/3ff52bbb3df4448e3eff4676d359560dac93dc95))
* **player:** station-wide visual themes ([433ab98](https://github.com/perminder-klair/subwave/commit/433ab98aaca50bebc3454cf60b643c6e92a421e5))
* **player:** station-wide visual themes ([5967bef](https://github.com/perminder-klair/subwave/commit/5967befa33cc83d9f6fb76a0dc5221ccd71ba5ce))


### Bug Fixes

* **broadcast:** expand strftime in hourly archive path ([358cb94](https://github.com/perminder-klair/subwave/commit/358cb9481ea6f6c05651a720f7443011fc0d835c))
* **broadcast:** expand strftime in hourly archive path ([bc00d5c](https://github.com/perminder-klair/subwave/commit/bc00d5cf63793a853815e5b8c76c1cc4e3e4bcf3))
* **controller:** include station in /now-playing dj block so player header shows it ([d1a1b01](https://github.com/perminder-klair/subwave/commit/d1a1b014e316d55b846d017c052cfba276067997))
* **controller:** raise global JSON body limit so persona avatar uploads work ([f7f809f](https://github.com/perminder-klair/subwave/commit/f7f809f2921f605de1c3a372e807bf6a73f34511))
* **controller:** raise global JSON body limit so persona avatar uploads work ([09ddbd0](https://github.com/perminder-klair/subwave/commit/09ddbd014ecd9169e9352fd0997b2cda76ee3c6e))
* honour configured station name in DJ speech + Icecast mounts ([317aec8](https://github.com/perminder-klair/subwave/commit/317aec87a12a17cbd9ca34f0fdf9523b4742b78e))
* honour configured station name in DJ speech + Icecast mounts ([098b98c](https://github.com/perminder-klair/subwave/commit/098b98ca75d8a0ef59c7d30eb6ca7ba919aab735))
* **player:** show configured station name + lead DotRail with Schedule ([ad8474a](https://github.com/perminder-klair/subwave/commit/ad8474ac16ad82416959ee8120ff03281108f2d3))
* **tagger:** friendly preflight + auto-pull for embedding failures ([d980f9d](https://github.com/perminder-klair/subwave/commit/d980f9d79f068b924c7d5237cbed35b724cf020c))
* **tagger:** friendly preflight + auto-pull for embedding failures ([3721b1b](https://github.com/perminder-klair/subwave/commit/3721b1ba37338a950206483fa3fa65974014e0f9))
* **web:** keep Safari iOS on MP3 and auto-reconnect stalled &lt;audio&gt; ([861b68f](https://github.com/perminder-klair/subwave/commit/861b68fd946e559dcdcdb97a646eae3079be073f))
* **web:** keep Safari iOS on MP3 and auto-reconnect stalled audio ([2c1a439](https://github.com/perminder-klair/subwave/commit/2c1a439b2ec486d269774ab043233934c985791a))
* **web:** mobile layout regressions in admin panels ([c03fc33](https://github.com/perminder-klair/subwave/commit/c03fc33dde1eecc15430180a41aea675cbfb75a7))
* **web:** mobile layout regressions in admin panels ([d210b1e](https://github.com/perminder-klair/subwave/commit/d210b1ef863f44b7511ab0ebfea86d5d6f1f2b33))
* **web:** move Schedule above Timeline in the player DotRail ([e99d581](https://github.com/perminder-klair/subwave/commit/e99d58125da8523a5909c325a24fca179ab04756))
* **web:** wrap long DJ thinking line on narrow screens ([22fc061](https://github.com/perminder-klair/subwave/commit/22fc0619d8e6f490fb9825ff9ffa28cbd2722764))
* **web:** wrap long DJ thinking line on narrow screens ([20e6af6](https://github.com/perminder-klair/subwave/commit/20e6af67edf54b03d1d0e72b0be2387b8e6a0b09))

## [0.1.26](https://github.com/perminder-klair/subwave/compare/v0.1.25...v0.1.26) (2026-05-27)


### Features

* **controller:** embedding-propagated library tagger (SQLite + sqlite-vec) ([#157](https://github.com/perminder-klair/subwave/issues/157)) ([ec406b7](https://github.com/perminder-klair/subwave/commit/ec406b79d9b4600272440ce49ef47b5bfbb312ba))
* **tts:** tts-heavy sidecar for Chatterbox + PocketTTS ([#110](https://github.com/perminder-klair/subwave/issues/110)) ([419c25d](https://github.com/perminder-klair/subwave/commit/419c25d1ca937a6a48943ff6979bd1d2146cc132))


### Bug Fixes

* **cli:** bypass Bun's broken macOS stdin in curl|sh flow ([#165](https://github.com/perminder-klair/subwave/issues/165)) ([6bb5bb5](https://github.com/perminder-klair/subwave/commit/6bb5bb58473341d709fcde51b7b6a6abac23d468))
* **cli:** single-quote .env values + docker-group hint ([#156](https://github.com/perminder-klair/subwave/issues/156)) ([10c115d](https://github.com/perminder-klair/subwave/commit/10c115d04712138265e03055aec6bf1e425982c1))


### Refactors

* **settings:** split shows + schedule into state/schedule.json ([#162](https://github.com/perminder-klair/subwave/issues/162)) ([c5e454e](https://github.com/perminder-klair/subwave/commit/c5e454ec0cd27f2ab33e4e4342ec7c24c47b1487))

## [0.1.25](https://github.com/perminder-klair/subwave/compare/v0.1.24...v0.1.25) (2026-05-26)


### Documentation

* **readme:** humanize prose, add Features section, fix stale facts ([0b4256a](https://github.com/perminder-klair/subwave/commit/0b4256a4b27b88a98932d6c491ec8335741aa6ca))
* **readme:** humanize prose, add Features section, fix stale facts ([afda8ff](https://github.com/perminder-klair/subwave/commit/afda8ffa816fd53a07b69f46000184bc188196c3))

## [0.1.24](https://github.com/perminder-klair/subwave/compare/v0.1.23...v0.1.24) (2026-05-25)


### Bug Fixes

* **caddy:** use named matcher for multi-path stream handle ([9ae0471](https://github.com/perminder-klair/subwave/commit/9ae0471a90dde7aad79bd22d4923a99ef893faf8))
* **caddy:** use named matcher for multi-path stream handle ([bdb98d8](https://github.com/perminder-klair/subwave/commit/bdb98d8912cdb7733be2de57dd71721bae406de7))

## [0.1.23](https://github.com/perminder-klair/subwave/compare/v0.1.22...v0.1.23) (2026-05-25)


### Features

* **admin:** audio preview for jingles and sound effects ([#141](https://github.com/perminder-klair/subwave/issues/141)) ([005983b](https://github.com/perminder-klair/subwave/commit/005983bbc7e29d5c751a48c9a72b3cc9e6670900))
* **broadcast:** add Ogg-Opus stream alongside MP3 ([#142](https://github.com/perminder-klair/subwave/issues/142)) ([c542285](https://github.com/perminder-klair/subwave/commit/c542285c6eb619c0e7f563ff03bcdc93c67d764b))
* **controller:** add curiosity, album-anniversary, library-deep-cut skills ([3999f63](https://github.com/perminder-klair/subwave/commit/3999f636335c1397a59676dbb3bf09bb28118089))
* **controller:** add curiosity, album-anniversary, library-deep-cut skills ([aa3913e](https://github.com/perminder-klair/subwave/commit/aa3913e19f2ac324d3ea52c03c9f992284aab2c0))
* **web:** haptic feedback on drawer open/close ([345d6f8](https://github.com/perminder-klair/subwave/commit/345d6f851566c924e4a8a3d28b9b3f89e04e3e2a))
* **web:** haptic feedback on drawer open/close ([bab87c0](https://github.com/perminder-klair/subwave/commit/bab87c0893fe2fc592b31256d9f5273203f45165))


### Bug Fixes

* **ci:** pin release-please target-branch to main ([9138de0](https://github.com/perminder-klair/subwave/commit/9138de0cd8cb064270f91aa8a7972fbfc2b6a3a6))
* **ci:** pin release-please target-branch to main + restore conventional history ([db33b3b](https://github.com/perminder-klair/subwave/commit/db33b3beaa2464ec3160b59491a19d6c8f471c06))
* **controller:** harden DJ segments against transient LLM/IPC failures ([#140](https://github.com/perminder-klair/subwave/issues/140)) ([#145](https://github.com/perminder-klair/subwave/issues/145)) ([6a560c9](https://github.com/perminder-klair/subwave/commit/6a560c962f374b5747954cd3da68540362c03b8e))
* **skill:** worktree-dev prep mirrors operator's declarative state ([f433bb5](https://github.com/perminder-klair/subwave/commit/f433bb583a99b86584d47ac2a2e9769a54749878))


### Performance

* **broadcast:** drop log verbosity and make hourly archive toggleable ([#139](https://github.com/perminder-klair/subwave/issues/139)) ([d642d84](https://github.com/perminder-klair/subwave/commit/d642d84b6cd56e605d6e0d66c37def80e9a3f3e4))

## [0.1.22](https://github.com/perminder-klair/subwave/compare/v0.1.21...v0.1.22) (2026-05-25)


### Bug Fixes

* **web:** unblock image build — ripple.tsx tailwind order + inline-style lint ([b5b4dea](https://github.com/perminder-klair/subwave/commit/b5b4dea523689b95831317bf818ad4cc4e3bae7e))

## [0.1.21](https://github.com/perminder-klair/subwave/compare/v0.1.20...v0.1.21) (2026-05-25)


### Features

* scrobble to Last.fm and ListenBrainz ([#121](https://github.com/perminder-klair/subwave/issues/121)) ([#126](https://github.com/perminder-klair/subwave/issues/126)) ([fb76507](https://github.com/perminder-klair/subwave/commit/fb765078890d336a6ee0caa831f75f0f2e45c7d8))
* **web:** ripple effect behind now-playing artwork ([#129](https://github.com/perminder-klair/subwave/issues/129)) ([d4e3819](https://github.com/perminder-klair/subwave/commit/d4e38199f938d0f626370ed33bca211585fdfc9e))


### Bug Fixes

* **skill:** worktree-dev prep skips onboarding and follows root compose layout ([#127](https://github.com/perminder-klair/subwave/issues/127)) ([b59d41e](https://github.com/perminder-klair/subwave/commit/b59d41e6337d41a7fe2a86bcaa93bacd885e70b5))
* **tagger:** load wizard config in tag-library CLI ([#123](https://github.com/perminder-klair/subwave/issues/123)) ([b974eb9](https://github.com/perminder-klair/subwave/commit/b974eb96485a367b45541b984190fdb4222ea805)), closes [#122](https://github.com/perminder-klair/subwave/issues/122)


### Documentation

* **setup:** align with merged broadcast container ([#125](https://github.com/perminder-klair/subwave/issues/125)) ([ccd44d7](https://github.com/perminder-klair/subwave/commit/ccd44d77da4c07901c0afb823096b393823850c8))
* **skill:** warn against squash-merging release PRs ([8777cd0](https://github.com/perminder-klair/subwave/commit/8777cd0502d20e9b35ad5287a26fc293cf1cc7c5))


### Refactors

* **admin:** rename Mixer section to Station, move Crossfade to Danger zone ([#128](https://github.com/perminder-klair/subwave/issues/128)) ([56b1135](https://github.com/perminder-klair/subwave/commit/56b11351a7cec688c5832d003465f542156b2c8b))

## [0.1.20](https://github.com/perminder-klair/subwave/compare/v0.1.19...v0.1.20) (2026-05-25)


### Features

* admin archives, listener history, outbound webhooks ([#119](https://github.com/perminder-klair/subwave/issues/119)) ([f0389e5](https://github.com/perminder-klair/subwave/commit/f0389e599c1150af243472af9e16e1301a4a7948))

## [0.1.19](https://github.com/perminder-klair/subwave/compare/v0.1.18...v0.1.19) (2026-05-24)


### Features

* **admin/library:** tidy KPI grid and slim tracks table ([4e7d376](https://github.com/perminder-klair/subwave/commit/4e7d376d897379951cdada316b89fa7cf85163fa))
* **web/player:** tactile press + haptics on transport controls ([7779424](https://github.com/perminder-klair/subwave/commit/77794248626b2e8e7e9f497165122e75d719ab91))


### Bug Fixes

* **web/landing:** stop mobile horizontal scroll from rotating DJ glyph ([c129c82](https://github.com/perminder-klair/subwave/commit/c129c823d6bfcd55b2011b3ac8e9fcd1e8d960bc))

## [0.1.18](https://github.com/perminder-klair/subwave/compare/v0.1.17...v0.1.18) (2026-05-24)


### Documentation

* plan to swap Ollama provider to ai-sdk-ollama ([30e27b8](https://github.com/perminder-klair/subwave/commit/30e27b8ebfa209e4dcaded7203633a63a6ed37dd))

## [0.1.17](https://github.com/perminder-klair/subwave/compare/v0.1.16...v0.1.17) (2026-05-24)


### Features

* **admin:** admin field for station + dashboard/settings polish ([ff1e558](https://github.com/perminder-klair/subwave/commit/ff1e558718f431e02f0c432af984d8407a56b452))


### Bug Fixes

* persist station name from setup wizard ([#102](https://github.com/perminder-klair/subwave/issues/102)) + admin polish ([f089c5b](https://github.com/perminder-klair/subwave/commit/f089c5bf090d49e2c051a3cb50ea0139bb2d9cd2))
* persist station name from setup wizard end-to-end ([f3e1941](https://github.com/perminder-klair/subwave/commit/f3e1941eaf71411ae0afaa278ab88911ce7f2fc9)), closes [#102](https://github.com/perminder-klair/subwave/issues/102)

## [0.1.16](https://github.com/perminder-klair/subwave/compare/v0.1.15...v0.1.16) (2026-05-24)


### Features

* **admin:** redo library page with working filters + coverage ([f7aaa65](https://github.com/perminder-klair/subwave/commit/f7aaa65eba60f0b8bdd1a456600631d7e4baed3f))
* **admin:** redo library page with working filters + coverage ([417b61a](https://github.com/perminder-klair/subwave/commit/417b61a39129a125b5939f164cb307ed3c872ffd))

## [0.1.15](https://github.com/perminder-klair/subwave/compare/v0.1.14...v0.1.15) (2026-05-24)


### Features

* **cli:** fetch TUI binary on demand for standalone installs ([f621d76](https://github.com/perminder-klair/subwave/commit/f621d7669390a1df8b7a3d238fa9f417112dddba))
* **cli:** fetch TUI binary on demand for standalone installs ([960c90d](https://github.com/perminder-klair/subwave/commit/960c90d04d5932b9f80fdc7e6dfc82a43e59eb34))


### Bug Fixes

* **cli:** declare tsx as a devDependency ([2c18532](https://github.com/perminder-klair/subwave/commit/2c185322ebba20a11de89ea7bd65121f24c2d608))

## [0.1.14](https://github.com/perminder-klair/subwave/compare/v0.1.13...v0.1.14) (2026-05-24)


### Bug Fixes

* **admin:** keep /admin/debug expansions from blowing out viewport ([37764b2](https://github.com/perminder-klair/subwave/commit/37764b2f2fa96489fdc6949adffc558471a14962))

## [0.1.13](https://github.com/perminder-klair/subwave/compare/v0.1.12...v0.1.13) (2026-05-24)


### Bug Fixes

* **landing:** tighten masthead nav bottom padding ([6856661](https://github.com/perminder-klair/subwave/commit/685666130a2745103d1c66856557c321b7b7e854))
* **landing:** tighten masthead nav bottom padding ([9c99bd9](https://github.com/perminder-klair/subwave/commit/9c99bd9ac9960c9918c87eabd0b4187706c9fa37))

## [0.1.12](https://github.com/perminder-klair/subwave/compare/v0.1.11...v0.1.12) (2026-05-24)


### Features

* **cli:** full-stack restart option + fix rebuild on standalone installs ([809f835](https://github.com/perminder-klair/subwave/commit/809f835c2cf0919ecc158bc2941b7c17ea759092))
* **cli:** wire `setup` through /onboarding/save + highlight Listen/Admin ([a414840](https://github.com/perminder-klair/subwave/commit/a414840f3358b6d76de9f4b8008429ebec623a3e))


### Bug Fixes

* **onboarding:** retrigger auto-playlist refresh after save ([4544f07](https://github.com/perminder-klair/subwave/commit/4544f07c80f4e86a71eec6b616341856bb3b279e))
* **setup:** drop stale setup-config cache to honour out-of-band writes ([ae64859](https://github.com/perminder-klair/subwave/commit/ae6485947919dd30edb51a6a3b656321025f2a8a))


### Reverts

* **web:** restore pseudo-random waveform fallback for iOS Safari ([4d47925](https://github.com/perminder-klair/subwave/commit/4d4792584ce609ef6cebcd88d27d6b73fe8ae82c))
* **web:** restore pseudo-random waveform fallback for iOS Safari ([3b7b9bd](https://github.com/perminder-klair/subwave/commit/3b7b9bd655803213ed5f8996df15cdbce34963b8))

## [0.1.11](https://github.com/perminder-klair/subwave/compare/v0.1.10...v0.1.11) (2026-05-24)


### Features

* **cli:** surface incomplete setup as a doctor finding ([fee3466](https://github.com/perminder-klair/subwave/commit/fee346651aa1e8f0c0437802ef899f539b85765a))


### Refactors

* **cli:** split init and setup responsibilities cleanly ([c0c1c35](https://github.com/perminder-klair/subwave/commit/c0c1c35823dd92bdc3060b3c5cceeed541f4b423))
* **onboarding:** default Ollama model to glm-5.1:cloud, drop DJ prompt field ([ccd2ac9](https://github.com/perminder-klair/subwave/commit/ccd2ac974d286f5eba62e791b4ffa30bdc007d45))

## [0.1.10](https://github.com/perminder-klair/subwave/compare/v0.1.9...v0.1.10) (2026-05-24)


### Documentation

* reflect the new init → start chaining in the install flow ([a263e7f](https://github.com/perminder-klair/subwave/commit/a263e7f14804537d7420d5f20de5704bd2e81fbc))

## [0.1.9](https://github.com/perminder-klair/subwave/compare/v0.1.8...v0.1.9) (2026-05-24)


### Features

* **cli:** auto-resolve env in `start` and chain init → start from the installer ([8955951](https://github.com/perminder-klair/subwave/commit/8955951a58affca0e8458b26ce08f8e842739bd7))

## [0.1.8](https://github.com/perminder-klair/subwave/compare/v0.1.7...v0.1.8) (2026-05-24)


### Bug Fixes

* **ci:** unblock v0.1.7 web image and CLI binary builds ([72edf43](https://github.com/perminder-klair/subwave/commit/72edf43bfb45807bc59a8edcbe76f733ff3b3213))

## [0.1.7](https://github.com/perminder-klair/subwave/compare/v0.1.6...v0.1.7) (2026-05-24)


### Features

* **cli:** add subwave update + tighten web/setup pages for the CLI ([5e94847](https://github.com/perminder-klair/subwave/commit/5e9484758ccc47e8897a9f97302af37c787fca81))
* **cli:** auto-detect Ollama + loopback-swap for the controller ([5db680c](https://github.com/perminder-klair/subwave/commit/5db680c15d7ad34857a779b72729e7bf40dfa840))
* **cli:** standalone subwave CLI with init, self-update, and curl|sh installer ([80eda73](https://github.com/perminder-klair/subwave/commit/80eda73d237091acda6b9407715d835c039f4b31))
* **dev:** hot-reload controller via bind-mounted src + tsx watch ([9129862](https://github.com/perminder-klair/subwave/commit/9129862346edf698723f82d666bcff114ba8a7bb))
* **docker:** add subwave-caddy image with baked-in Caddyfile ([6a24b15](https://github.com/perminder-klair/subwave/commit/6a24b15ea42c4094677dd5be751d6de2852dc88f))
* **docker:** add subwave-icecast image with auto-generated secrets ([69edcc2](https://github.com/perminder-klair/subwave/commit/69edcc2097eebab54430e91e066466c9aaf792f1))
* **docker:** bake radio.liq + sounds/ into liquidsoap and controller images ([ea31ae3](https://github.com/perminder-klair/subwave/commit/ea31ae3caf62360a37b6fa6e76ac36966ffa084f))
* **infra:** Cloudflare Worker for cli.getsubwave.com installer ([0ea2e3b](https://github.com/perminder-klair/subwave/commit/0ea2e3b21e161d88e91955d1c1592e3a46de8a7b))
* single-compose deploy + first-run web wizard ([0e6f353](https://github.com/perminder-klair/subwave/commit/0e6f353a65dce539c8c879b4fe3e0a87a2e9e839))


### Bug Fixes

* **cli:** auto-recover from root-owned state files via docker chown ([3f1c8f7](https://github.com/perminder-klair/subwave/commit/3f1c8f73fcb5f37cf7b898a71d8f5c9c650adffd))
* **cli:** default Navidrome to localhost, swap to host.docker.internal post-probe ([869360c](https://github.com/perminder-klair/subwave/commit/869360c86af98a6064d41dbdfcdb08d5424dc48d))
* **cli:** show dev as the third setup mode option ([840032f](https://github.com/perminder-klair/subwave/commit/840032f19be000f08eaa0278947a52ef7041ee23))
* **cli:** skip the SITE_URL prompt in dev mode ([d2796e0](https://github.com/perminder-klair/subwave/commit/d2796e0e0626e4b1fb98cba3073aa74b26a1dcdf))
* **setup:** stop infinite recursion from backticks in setup.sh heredoc ([5bbe210](https://github.com/perminder-klair/subwave/commit/5bbe2100338689ef3eef35ef25f90280544f5789))


### Documentation

* **cli:** point installer at cli.getsubwave.com (www.* is the landing page) ([5fcef84](https://github.com/perminder-klair/subwave/commit/5fcef84bc31bd1b21367309937558aab81daae50))
* **setup:** refresh remaining setup pages + use www.getsubwave.com ([6e7f7a7](https://github.com/perminder-klair/subwave/commit/6e7f7a7d06d784479d6e0966ca117c97b87e56f5))
* **web:** harden BYO-proxy guidance, drop it from QuickStart ([eaf538f](https://github.com/perminder-klair/subwave/commit/eaf538fa4c8d08d1447e26af52c05bece84615ab))


### Refactors

* CLI setup for single-compose, wizard at /onboarding ([c8e87c3](https://github.com/perminder-klair/subwave/commit/c8e87c357c77731257d3e718a8ac7a3adbd54437))
* **compose:** rename so prod is the default (docker-compose.yml) ([8ec2102](https://github.com/perminder-klair/subwave/commit/8ec21021618de007b48f7b6225bf2ed380c29508))

## [0.1.6](https://github.com/perminder-klair/subwave/compare/v0.1.5...v0.1.6) (2026-05-23)


### Bug Fixes

* **web:** drop misleading pseudo-random visualiser fallback ([44d4b48](https://github.com/perminder-klair/subwave/commit/44d4b48405b5a1f18ce1ae2038fe88806af19892))
* **web:** drop misleading pseudo-random visualiser fallback ([56cb7a8](https://github.com/perminder-klair/subwave/commit/56cb7a830d90fc5eaa06fd39d1e9dd8291ee916a))

## [0.1.5](https://github.com/perminder-klair/subwave/compare/v0.1.4...v0.1.5) (2026-05-23)


### Features

* **web:** motion pass — player, landing, admin ([d2b2419](https://github.com/perminder-klair/subwave/commit/d2b24199f41ac37f23c050011b1a8dacafcb41af))


### Refactors

* **web:** unify admin notifications through lib/notify ([e2c576f](https://github.com/perminder-klair/subwave/commit/e2c576fd56280317ecd2255ca2a97408110f333d))

## [0.1.4](https://github.com/perminder-klair/subwave/compare/v0.1.3...v0.1.4) (2026-05-23)


### Bug Fixes

* **controller:** make liquidsoap reachable from a natively-run controller ([1493783](https://github.com/perminder-klair/subwave/commit/14937830d9e12086ddcafe80a95d08652027c8b4))
* **controller:** make liquidsoap reachable from a natively-run controller ([c6da0db](https://github.com/perminder-klair/subwave/commit/c6da0db484ee729d32eda89f7043eb40fa4a0759))
* **worktree-dev:** chmod state/ so liquidsoap can write radio.log ([ebc1d0e](https://github.com/perminder-klair/subwave/commit/ebc1d0e4a7cb0a82b25a275b885c542ce0a1b803))
* **worktree-dev:** chmod state/ so liquidsoap can write radio.log ([f05aebb](https://github.com/perminder-klair/subwave/commit/f05aebb1abcfa569d50542c1e2a152734573c3ae))

## [0.1.3](https://github.com/perminder-klair/subwave/compare/v0.1.2...v0.1.3) (2026-05-23)


### Features

* **cli:** default setup mode to prod, reorder choices ([2a53725](https://github.com/perminder-klair/subwave/commit/2a53725bbb27776327070a3918f025992de2f224))
* **web:** default SUBWAVE_HOMEPAGE to player ([f93cbb9](https://github.com/perminder-klair/subwave/commit/f93cbb9bddda90fcfdaddaa82dc56e7cfdac85fe))


### Bug Fixes

* **cli:** pull published images in prod instead of rebuilding from source ([6386899](https://github.com/perminder-klair/subwave/commit/6386899208fc63dedbde27a50716d3225d81270d))
* **docker:** block dev env files from leaking into prod web image ([0024495](https://github.com/perminder-klair/subwave/commit/0024495a43397fcd6c1d8fa4e228afab10b06b10))
* **docker:** unify prod and dev on host port 7700 ([255555a](https://github.com/perminder-klair/subwave/commit/255555af2c4eedcbfe0bd9338bae60bd4ce68d20))

## [0.1.2](https://github.com/perminder-klair/subwave/compare/v0.1.1...v0.1.2) (2026-05-23)


### Features

* **tui:** auto-tune-in on mount ([e7a1466](https://github.com/perminder-klair/subwave/commit/e7a1466d7295b31bbef09acd71bc96a4457b4032))


### Bug Fixes

* **cli:** always build on setup and make port detection Linux-friendly ([7b53c3c](https://github.com/perminder-klair/subwave/commit/7b53c3c0059216cf12c0576dd3da4fd7bb237971))

## [0.1.1](https://github.com/perminder-klair/subwave/compare/v0.1.0...v0.1.1) (2026-05-23)


### Bug Fixes

* actually take the stream off air on stop ([b4416dc](https://github.com/perminder-klair/subwave/commit/b4416dc0c1325da6724068d9d8848b8e93c50ddf))
* **cli:** read radio.log via container when host read is blocked ([55da14f](https://github.com/perminder-klair/subwave/commit/55da14fe72ffcab97db27f488a343552fad0e500))
* don't force a Kokoro voice fallback onto non-Kokoro engines ([99e54a5](https://github.com/perminder-klair/subwave/commit/99e54a59b50d24c03bfe0df1c37590003a630bbc))
* reset persona voice when switching TTS engine ([f060abe](https://github.com/perminder-klair/subwave/commit/f060abef35544f7f0520a6a2fd2adbb8142c8424))
* sanitize persona voice per-engine at save time ([bf4cc91](https://github.com/perminder-klair/subwave/commit/bf4cc918b5b62594dc09a3ec42de6fe27c4dfb7a))
* subshell the cd fallback in health-check repo resolution ([8bfca47](https://github.com/perminder-klair/subwave/commit/8bfca47527868051aa2d4887d53bbd48aab5ce9d))
* subshell the cd fallback in health-check repo resolution ([c59de13](https://github.com/perminder-klair/subwave/commit/c59de13efe48178ff9af188c56c3d095be49a0b3))
* use a sentinel for the Chatterbox built-in-voice Select option ([9c65a32](https://github.com/perminder-klair/subwave/commit/9c65a32171e09b90989fbe22bb44233e0c684a13))
* use the built-in-voice Select sentinel in SettingsPanel too ([b64ea79](https://github.com/perminder-klair/subwave/commit/b64ea79a507217247f4af6e9166def6ac2c40305))


### Documentation

* add live demo links to README ([22198a7](https://github.com/perminder-klair/subwave/commit/22198a7b4ae545691ef6d5aa495b5e5b6c7abc88))
* add live demo links to README ([97c370b](https://github.com/perminder-klair/subwave/commit/97c370b5afd09d4bbbb841c81e20403edc5dc452))
* add operator manual for the admin console ([276b1ec](https://github.com/perminder-klair/subwave/commit/276b1ec20ae0b7528d7b206d9268ceb290822508))
* include Chatterbox wherever the TTS engines are enumerated ([1013ba6](https://github.com/perminder-klair/subwave/commit/1013ba6f50a428ae28ba94949c5c46943993c0e3))
* link setup and manual pages from the README's live-demo list ([24d66ea](https://github.com/perminder-klair/subwave/commit/24d66ea9c8fda2b9f77af08dd22a8a7348f4a48e))
* refresh README for personas, shows, skills, and cloud TTS ([328bab5](https://github.com/perminder-klair/subwave/commit/328bab50cfcbe49930398edc25f6f312e9b5fd30))
* refresh README for personas, shows, skills, and cloud TTS ([26d87d7](https://github.com/perminder-klair/subwave/commit/26d87d76a98db45d757e2623043627918023ba2c))
