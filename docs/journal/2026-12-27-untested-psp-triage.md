# December 27 PSP library triage

## Scope and method

The local `@untested` folder contained nine ISO images. The pass used Chromium with an isolated Memory Stick and an Apple Metal WebGPU adapter. Desktop tests used 4× rendering and xBRZ textures unless otherwise noted. Fast-forward was used for some introductions. Gameplay timings were taken at normal speed. The final walkthroughs kept a single game running and used the regular title, profile and mission flows.

## Results

| Game | Destination | Verified result |
| --- | --- | --- |
| Armored Core 3 Portable | `ingame` | Entered the first evaluation mission, moved the mech and locked onto an enemy. It presented about 29 FPS at 4× over a three-second sample. |
| Burnout Legends | `ingame` | Created and saved a profile, drove in the first race and triggered a wall takedown. The player displayed 30 FPS during the takedown. |
| Def Jam: Fight for NY: The Takeover | `0. no-boot` | Presented black scanouts with both JavaScript and Wasm in split-worker mode. The same main thread waited on VBlank at `0x089E8878` with the renderer on the browser main thread, and the presented framebuffer contained no color data. The [UMD descriptor ioctl](2026-12-27-umd-volume-descriptor.md) succeeded after the fix. The title menu remained inaccessible. |
| Everybody’s Golf 2 | `ingame` | Created a profile, reached the Beginner challenge at Nakagawa Public Golf Course, and took the first shot on hole 10. |
| EyePet Adventures | `0. no-boot` | The emulated clock advanced with no displayed frames. A synthetic browser camera connected, but the game kept polling `sceUsbAccGetAuthStat` before requesting video. The [HLE diagnostic](2026-12-27-unimplemented-hle-dialog.md) exposes the exact call. |
| Fired Up | `5. slow` | Reached Capital City, moved and triggered weapons. At 4× it presented 11 frames in 5.8 seconds. The instrumented renderer spent 5.46 seconds in its render method and less than 1 ms in the measured readbacks. The introduction stayed slow when lowering resolution and turning xBRZ off. |
| Macross Ultimate Frontier | `ingame` | Created and saved a campaign with the default character names, entered the VF-0 mock combat mission, steered and fired weapons. It presented 185 frames in 6.17 seconds at 4×. |
| Split/Second | `5. slow` | Created and saved a profile, selected the Ryback Brawler, and reached the Airport Terminal race. Presentation stayed near 3 FPS during the opening on both 4× and 1×. |
| TalkMan | `6. audio-issues` | The [extended audio initializer](2026-12-27-talkman-extended-audio-input.md) let the game reach its microphone test after the movie. It polled USB product `0x025B` and recorded through `sceAudioInputBlocking`. With silent input it displayed a failed pronunciation result. |

All nine files were moved to existing local library folders without overwriting files. The destination paths and the absence of ISO files in `@untested` were verified. The `ingame` entries cover the initial playable scenes.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
