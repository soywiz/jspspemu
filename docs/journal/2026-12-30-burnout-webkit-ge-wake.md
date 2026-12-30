# Wake the WebKit GE worker after a pause

## Reproduction

Played the European Burnout Legends 2.00 disc in headless WebKit with Apple WebGPU, dedicated Wasm, native-size textures and 4× internal rendering. FSR, FXAA and frame generation were disabled. Used a temporary browser profile and the ordinary Memory Stick dialogs. The Compact World Tour race at Interstate Interchange ran through all three laps to the results screen with one takedown, 640 Burnout Points and a best lap of 1:23.63. The first 520 gameplay vblanks measured 29.56 presented FPS at normal speed. Fast-forward was used for longer portions of the race and excluded from that measurement.

After the game autosaved, a fresh WebKit process loaded the same profile and the save dialog still showed 640 points. The browser received nonzero stereo sample buffers during reopening and menu playback with the QA output muted. Earlier [Chromium verification](2026-12-30-hle-legacy-game-sharing-result.md) reached the same two-driver race through Game Sharing.

## Investigation

Several resumes from an idle menu in WebKit had a roughly one-second gap between guest vblanks. A paired trace showed that the CPU was inside the first GE enqueue during the gap. After 6.5 seconds of idle time, its request took 975–1,000 ms to reach the worker port callback. The processing queue had no additional delay. Consecutive menu runs without the idle interval stayed close to 30 FPS.

A wake message sent from the page to the worker after the idle gap arrived at the same time as the delayed port message. A periodic 250 ms worker timer removed the gap in the scratch test. Signaling an asynchronous wait in shared memory on the first new request removed the gap without a periodic timer. The result held when the wake listener emitted no diagnostic messages.

## Change

In WebKit, the first ordered GE request after 500 ms of inactivity now signals the GE worker through its existing shared mailbox. The worker waits asynchronously for that signal. All commands and replies continue through their existing ordered paths. The GE wakes only when the CPU sends new work.

## Verification

| WebKit 4× replay after a 6.5-second pause | Longest guest vblank interval | Presented FPS |
| --- | ---: | ---: |
| Production control, menu | 994–1,000 ms | 18.5 |
| Fixed build, menu, four samples in two launches | 20–21 ms | 29.9–30.0 |
| Fixed build, active race | 23 ms | 29.9 |

The fixed build also replayed 600 race vblanks after loading the grid at 29.42 FPS, including a 203 ms first gap. It delivered 3,366 stereo audio buffers with nonzero samples. The menu and gameplay tests recorded zero JavaScript dynarec compilations, zero Wasm failures and no emulator dialogs. Testing used headless WebKit. Cold restore latency remains visible.

`npm run build` passed. The regression test saw zero of two expected WebKit wake signals on the control build. The fixed build passed all 1,529 unit tests, 14 serve and player checks, and four targeted Wasm PSP integration tests for GE callbacks, callback state, interrupt suspension and dithering.

Moved the European 2.00 ISO from `ingame` to `perfect` in the local library after verifying the complete race, profile save and reload, and the pause fix. Checked that the original path was absent and the destination retained the same device, inode and 505,905,152-byte size. The scope was the tested campaign event and the prior Game Sharing race.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
