# Gitaroo Man Lives! menu blending

## Problem

After the missing-file fix, the title and movies ran smoothly but the Single Play menu advanced at only 1–2 FPS. The GE worker copied the whole 960×544 target 24,000 times in five frames over 3.202 seconds. The line effects used dithered RGBA8888 with ordinary source-over blending. The feedback path took one copy per primitive. There were no synchronous readbacks in that sample.

## Change and limits

Allow WebGPU to blend dithered RGBA8888 with Add, source alpha and one minus source alpha in fast mode. This dithers the source before blending, which can change low bits. The PSP dither fixture shows that dithering still matters in 8888, so accurate mode keeps the original ordering. The separate 16-bit option, unsupported masks and other equations keep their existing behavior.

## Verification

- Added a regression in test/gpuTest.ts. The fast path originally returned undefined. Checked accurate mode, a partial mask and subtraction too.
- Build, 451 unit checks, server check, 16 PSP cases including dither and 50 standalone GPU checks passed.
- From the same menu save, 306 frames and 306 vblanks in 5.101 s with 612 submissions, zero 960×544 feedback copies and zero readbacks. One 1024×544 copy per frame remained.
- A cold boot reached the menu at 60 FPS and started the story movie after name entry. One earlier attempt from a restored state stalled on movie initialization. That needs separate investigation.

## Screenshots

Single Play highlighted, same default 2× and fast settings. The background bubbles and character animation advance between samples.

![Before, Gitaroo main menu](./images/2026-12-20-gitaroo-dithered-alpha/before.png)

![After, Gitaroo main menu](./images/2026-12-20-gitaroo-dithered-alpha/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> gitaroo tampoco

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
