# Verify the Leaf Valley farm and the in-game diary

## Scope

[Relocation diagnostics](./2026-12-20-fixed-elf-relocation-diagnostics.md) and [optional artwork](./2026-12-20-optional-disc-artwork.md) explained two earlier startup warnings. The European release (ULES01489) still needed a play and persistence check at the 4× default.

## Test route

Started a new game with both workers in Chrome. Answered the Harvest Goddess, entered AZ and named the ranch. The naming prompt defaults to No, so repeatedly confirming only reopens the keyboard. Selected Yes with Up to continue. Verified the status bar, minimap, field tile highlight and changing camera as the farmer crossed the plot and turned back toward the house. Stored slot 1 outside on Spring 1. Used the indoor desk to save to diary 1 and go to bed.

## Timing and audio

The introduction had short audio gaps around scene loads. One 13.4 s transition advanced 13.15 s of PSP time. During a run toward the ocean fence, the game presented 152 frames in 5.102 s, with 305 vblanks and no synchronous downloads. The six-second sample around the run had all 281 music callbacks filled. In the house the music channel delivered 282 full callbacks in six seconds. Sampled emulated PCM directly. Channel 0 carried intermittent footsteps and barking. Channel 1 was silent across 397 packets in a separate sample and all 50 packets from channel 3 contained audio. Heard continuous music on channel 3.

## Recovery and limits

After a fresh launch, Continue listed AZ in Year 1 on Spring 2. Confirmed the selected entry and saw the game read the 11,008-byte DATA.BIN in `ULES01489_SUGARMIN_0001`. The farmer appeared indoors at 06:00 on Tuesday. Emulator slot 1 restored Monday outside instead. Running past the field toward the barn and dog presented 210 frames in 7.041 s with 422 vblanks, no synchronous downloads and 328 complete music callbacks over the last seven seconds.

Moved the disc from `ingame` to `perfect` for the tested route. The initial loading dips did not recur during either run. Later seasons, town events and sustained play remain untested. This check changes no code.

## Screenshots

Diary 1 at 4× immediately after saving, then at the load confirmation after a fresh launch. The name, ranch, year and day match.

![Before, Leaf Valley diary 1 for AZ in spring of year 1](./images/2026-12-21-leaf-valley-diary/before.png)

![After, Leaf Valley diary 1 for AZ in spring of year 1](./images/2026-12-21-leaf-valley-diary/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
