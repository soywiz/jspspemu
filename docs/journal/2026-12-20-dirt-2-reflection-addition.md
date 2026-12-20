# Avoid a destination copy per triangle on additive 4444 reflections

## Problem

At 4×, Colin McRae DiRT 2 issued 24,939 copies of 256×256 regions across 153 presentations in an arcade race. That is 163 such copies per frame. The car reflection pass is a 64×64 target at native scale.

## Investigation

- [PPSSPP's BlueToAlpha option](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1230-L1246) pointed to the RGB565 draw with a 0x0fffff mask after rendering RGBA4444 at VRAM offset 0xcc000. That sprite accounted for just one copy per frame. It still uses the normal masked path here.
- The other 162 copies came from the preceding source-alpha addition. The vertices form a curved mesh with a rotating transform, which rules out the shortcut for disjoint screen tiles. The destination factor is fixed white. The [Jpcsp software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1354-L1386) applies the source and destination terms before addition.
- I also checked the filled letters in the position label against the swizzled 48×32 indexed texture. Its palette alpha already fills the counters of the P and O.

## Change

In fast 16-bit mode, apply the GE integer source-alpha term before dithering and quantizing the source to four bits. WebGPU adds it to the existing destination with unit factors. Precise mode keeps the original ordering and feedback reads. Partial masks, non-copy logic operations, subtraction and other destination factors retain their previous paths.

## Verification

- Before the change the unit test found no native blend and the WebGPU test found one unwanted copy. The latter covers all 256 source alpha values in both modes. The build, 459 unit tests, two browser-server tests and 51 standalone WebGPU tests passed. All 35 selected PSP graphics and display fixtures passed.
- Created a profile in Spanish, started an arcade circuit race, saved slot 1 and restored it in Chrome with both workers. The initial rerun with the other graphics tests running showed 147 presentations in 5.1 seconds. Driving from the grid gave 184 presentations, 184 small copies and 369 vblanks in 6.15 seconds. The game clock advanced by 6.158 seconds. The reduction in command count leaves more GPU headroom at the same 30 FPS target.
- Moved the disc from `@untested` to `ingame`. I have not finished a race or checked the other modes.

## Remaining risk

The four-bit approximation can change a channel by one step per blend. Repeated layers can accumulate error. In the 350×285 region starting at (275, 212) around the car, 847 of 99,750 screenshot pixels differed, by at most 17 per channel.

## Screenshots

Slot 1 with the car stationary at the start, original camera and 4× render scale in both runs. The timer differs by 1.683 seconds. The reflection changed slightly while the extra per-triangle copies disappeared.

![Before, DiRT 2 arcade race at the starting arch](./images/2026-12-20-dirt-2-reflection-addition/before.png)

![After, DiRT 2 arcade race at the starting arch](./images/2026-12-20-dirt-2-reflection-addition/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
