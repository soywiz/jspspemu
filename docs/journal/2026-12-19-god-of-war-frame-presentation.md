# Keep the PSP display buffers resident between vertical blanks

## Problem

God of War: Chains of Olympus showed flashes and appeared to return to older frames in the first Attica fight. In the split-worker player, a GE draw could copy an incomplete frame to the canvas. The next display check could also fall back to RAM because it only looked at the active render target. An eight-second capture from the fight contained 43 briefly dark samples, and the player switched between its RAM and WebGPU canvases 147 times in that interval.

## Investigation

Presenting at guest vertical blank removed the brief dark frames, but it often left the framebuffer in RAM. Looking up the requested GPU surface exposed a second issue. Effects in the fight used enough temporary targets to evict both display buffers. Requiring a pending VRAM snapshot for scanout also made a CPU read discard an otherwise valid display surface. PPSSPP looks up the display surface independently of the current render target from its address, stride, and format. [PPSSPP framebuffer manager](https://raw.githubusercontent.com/hrydgard/ppsspp/master/GPU/Common/FramebufferManagerCommon.cpp)

## Change

The split GE worker now presents game lists at guest vertical blank. WebGPU can present the matching cached surface while the GE draws another target, and the cache reserves room for the two most recent display addresses. A CPU read preserves the resident image. Overlapping color or depth writes and CPU writes invalidate it so the ordinary RAM fallback can supply updated pixels.

## Verification

- The framebuffer regression checks cover switching to an inactive rendered surface without downloading it, retaining it through temporary target pressure, preserving it across a CPU read, and invalidating it after overlapping writes. The inactive-surface check failed against the previous framebuffer implementation.
- The build, 254 emulator unit tests, isolated-server test, and five PSP graphics integration tests passed. The bundled Sprite Sample rendered and animated with the built player.
- In the browser, the same Attica save showed no canvas switches during the corrected combat captures. A separate capture logged 114 newly presented frames in order while moving and attacking. The original brief dark frames were absent in the matched footage. This verifies the opening fight with the default worker setup. Combat still ran below full speed.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

```text
el god of war no v aa full speed pero además saca artefactos, a veces hay flickering y desaparecen cosas en algunos frames
primero arreegla el que se vea bien
a veces además del flicker se vuelve a fotogramas anteriores
```
