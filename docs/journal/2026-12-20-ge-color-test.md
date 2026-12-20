# Restore masked color testing on the GE

## Problem

The selected entry was invisible on the Tales of Phantasia Cross Edition title screen. Pressing Circle could attempt to load a save without showing the active choice. A trace of an empty Memory Stick returned no data from ListLoad.

## Investigation and change

Captured the entire 512×480 intermediate target before the game shrinks it for display. Limiting the capture to the top 272 rows hid most of the menu. The missing selection was already absent in that target. The game initializes stencil, marks black texels using an RGB equality test, then draws only in the unmarked areas. The renderer ignored COLORTESTENABLE and marked the entire rectangle.

WebGPU now compares masked 24-bit RGB against CREF using CTST and CMSK after fog and before blending or stencil writes. Clear mode bypasses this test. Compared PPSSPP's `GPU/Software/DrawPixel.cpp` and `GPU/Common/FragmentShaderGenerator.cpp` at `cde820ca0632f70551369189e8f29146da5858c1` and Jpcsp's `RendererTemplate.java` at `00ac4d6daedd89c0492093ae83fb0d3d819af414`.

## Verification

Replayed the same menu submission 1110 at 1×. The highlighted Continue option and the forest behind the title return. The selection itself is unchanged.

![The selected row between New Game and Customize is blank](images/2026-12-20-ge-color-test/before.png)

![Continue is visible in green and white on the same captured frame](images/2026-12-20-ge-color-test/after.png)

The initial regression read red where the mask should have discarded the fragment. All 19 WebGPU edge tests, 364 unit tests, server test and build passed. The test covers all four comparisons and a stencil-only pass. At 2×, filtering can independently lose RGB in texels with zero alpha. That needs a separate fix.

## Prompts

- Hay juegos que señeccionan por defecto cargar en vez de juego nuevo y me da la sensación de que hay algo mal en detectar si hay partida nueva en algunos juegos
- No sé si el little big planet saca eso. Eran algunos juegos. Tampoco sé si sigue pasando o si lo has arreglado

## Execution metadata

- Date 2026-12-20
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
