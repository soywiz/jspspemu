# Measure WipEout Pure's RGBA halfword readback

## Reproduction

Replayed 360 guest VBlanks from a local European Vineta K grid state at VBlank 4,283. Held acceleration starting at VBlank 65 and steered at VBlanks 330–349. Used Wasm and split CPU and GE workers in headless Playwright WebKit and Chromium. At 4× with xBRZ, the repeat reached 36.93 FPS in WebKit and 47.55 FPS in Chromium. WebKit at 1× with native textures reached 50.90 FPS. Each repeat presented 356 frames with zero JavaScript dynarec compilations and zero Wasm failures.

## Verification

In the matched 180-VBlank traces with native textures, the warm 4× window took 4.81 seconds and the CPU recorded 2.40 seconds inside its VRAM access calls. At 1× the window took 3.75 seconds with 1.40 seconds inside those calls. The traced canvas downloads on the GE side occupied 1.66 and 0.58 seconds respectively. The CPU and GE measurements overlap. The recurring guest requests were for two bytes at addresses including `0x04130380` and `0x0412059A`. These addresses belonged to a 256-pixel-wide RGBA8888 effect target, even though the game reads halfwords.

- A first probe for 16-bit color surfaces logged zero hits. Extending it to halves of RGBA8888 words reached 35.80 FPS at 4× in WebKit. When the single-pixel canvas read was followed by a bulk canvas read in the same submission, 34 of 268 compared halfwords differed. Reversing the reads produced 30 disagreements in 271 comparisons. For the recurring sample at x=224 and y=128, the bulk result was `0x0000` after the small read but `0x0303` when read first. The proof runs always returned the bulk result to the guest.
- Using the existing mapped row predictor provided 1,167 cached samples without a disagreement against the bulk download. Its warm performance was 35.88 FPS and one first launch had a 618 ms interval.
- A separate exact-pixel predictor copied only recently requested 32-bit words. Its 1,604 mapped hits matched the bulk reads and the warm replay reached 36.66 FPS.

The current renderer remains in use. The predicted data paths reduced the amount copied but left the 4× warm rate near the 36.93 FPS control. The order dependence occurred in a diagnostic canvas path. The current release uses the bulk path for the game's RGBA8888 halfwords. WipEout Pure remains in `5. slow`.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
