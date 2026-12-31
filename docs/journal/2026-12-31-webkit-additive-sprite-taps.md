# Combine translated additive sprites on WebKit

## Problem

The Vineta K start in WipEout Pure draws two sets of 660 short through sprites before a synchronous guest read of the effect buffer. The sprites implement horizontal and vertical filter passes with 11 translated rectangles per group. The resident source and destination are RGBA8888. Both RGB blend factors are one. Alpha, color, depth and stencil tests are disabled in these draws.

## Change

Combine each run of translated sprites into one bounding rectangle once an asynchronous WebKit pipeline is ready. The shader selects the contributing taps at each covered pixel. Each tap keeps its original fixed-point texture plane, integer bilinear sampling and RGB modulation. It then uses a single saturating additive blend into the live destination while preserving destination alpha. The two WipEout batches each fall from 660 sprites to 60 rectangles.

Admission checks the GE render state, format, exact integer translations, triangle order, vertex colors and framebuffer pitch. The specialized path is limited to large draws at 4× and above with a resident source after the first 30 presented frames. The existing shader renders draws that do not match or arrive before the asynchronous pipeline is ready. The 16 existing WGSL configurations remain byte-identical.

## Investigation notes

- The first prototype handled the vertical pass. The horizontal pass began at a negative X coordinate, which the first geometry check rejected. The existing scissor clips these coordinates. Allowing the negative start and continuing to reject right-edge pitch crossings preserved the original coverage.
- The paired GPU probe saved the destination, applied both draw paths from those same bytes, and compared the full draw region in both directions. The original reporter kept the control pixels in use. All 8,596,480 RGBA pixels matched across eight vertical and eight horizontal draws.
- A separate CPU-side cache of repeated texture planes reached 38.64 warm FPS compared with 38.70 FPS in the paired control. The cache stayed out of production.

## Verification

- Two alternating, 300-VBlank repeats of the rebuilt renderer at 4× with xBRZ averaged 39.59 warm FPS with the optimization and 38.82 FPS with the same GE bundle's admission disabled. The warm 95th-percentile guest VBlank interval fell from 30.9 ms to 28.7–29.1 ms. The first replays averaged 36.72 and 37.96 FPS respectively. Each replay presented 296 frames with no Wasm failures or JavaScript dynarec compilations.
- A resident-texture fixture compares horizontal and vertical taps over an initialized destination, including clipping, varied colors, overlap and saturation. It verifies that the additive pipeline is actually used. The fixture passed in headless WebKit, Chrome and Deno.
- The final GE trace recorded both effect targets taking the additive path. The build, 1,783 unit tests and 14 server checks passed. Five selected PSP fixtures for rectangles, filtering and render-target copies passed with both Wasm and the interpreter.
- Native Safari and longer races remain unverified. WipEout Pure remains in `5. slow`.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
