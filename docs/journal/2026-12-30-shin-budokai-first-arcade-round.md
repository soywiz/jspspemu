# Verify the first Shin Budokai Arcade round with Wasm

## Gameplay

Booted the local European Dragon Ball Z Shin Budokai disc from an empty Memory Stick in headless Chromium and WebKit. Used the renderer and Wasm changes through `81e57d5c`, separate CPU, compiler and GE workers, 4× Apple WebGPU, xBRZ textures, a device pixel ratio of 1 and display post-processing disabled. The browser test muted output. Both engines created the profile `A`, confirmed a 172 KiB game save through the PSP dialog, entered Arcade and played Goku against Android 18. Directional input and attacks changed positions and health. Both completed the round and reached the Continue prompt.

Moved the ISO from `@untested` to `ingame`. The file retained its device, inode and 811,728,896-byte size. No ISO images remain in `@untested`. The test covered one Arcade round. Story, additional stages, sound, reopening the regular profile save and installed Safari remain unverified.

## Matched performance

Restored one local emulator state at guest vblank 3,970 on both engines. Replayed 420 vblanks with the same seven movement and attack inputs. Both engines presented 418 images. At the end, the timer, health bars, character poses and 240-point hit matched visually. Texture detail differed slightly between engines. The regular speed and isolated turbo replays reported zero JavaScript dynarec compilations and zero Wasm errors.

| Engine | Presented FPS at normal speed | p95 vblank interval | Longest vblank interval | Isolated turbo, first / repeat |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 59.65 | 17.92 ms | 19.02 ms | 122.98 / 144.45 FPS |
| WebKit | 59.65 | 18.46 ms | 21.66 ms | 93.94–108.14 / 89.98–99.31 FPS |

Turbo used a separate 420-vblank replay from the same Continue prompt at guest vblank 8,040, with Cross pressed at relative vblanks 10–17. The two-engine full-round run verified gameplay and was excluded from the turbo comparison because the browsers ran concurrently.

## Cold WebKit stalls

On the first independent entry into combat, one 169.02 ms vblank interval contained a 156.36 ms synchronous GE stall update. An outstanding WebGPU queue fence took 173.74 ms and overlapped most of that gap. In one fresh WebKit rematch at normal speed, a 486.42 ms gap contained a 458.96 ms enqueue wait, and a later 335.02 ms gap contained a 318.44 ms stall update while a WebGPU fence took 337.48 ms. These timings identify where the guest CPU waited. The cause of the enqueue delay remains open.

The next fresh rematch with xBRZ disabled and the following xBRZ control reached 58.63 and 58.64 FPS, with first gaps of 137.28 and 135.32 ms. All three repeat runs reached 59.56–59.57 FPS with maximum intervals of 25.02–27.02 ms. The two xBRZ controls differed more than the filter comparison. Keep the existing default.

A separate turbo trace matched enqueue acknowledgment to port arrival and handler entry. Median port arrival was 0.22–0.32 ms on WebKit and 0.04–0.05 ms on Chromium. The median arrival-to-handler interval rounded to zero. This trace did not reproduce the nearly half-second enqueue, so it leaves the cause open. The older profiling server expected an obsolete Wasm emitter signature. The matched replay used only its port timing hooks on the current profiling server. Production code was unchanged for this verification.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
