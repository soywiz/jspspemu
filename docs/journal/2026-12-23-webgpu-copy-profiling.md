# Isolate WebGPU copy counters from passes

## Finding

A temporary GPU worker counter stopped a MediEvil profiling session. It wrapped both copy and pass methods and read the first argument's aspect before calling the original function. The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) starts compute passes with no descriptor. A minimal encoder reproduced the undefined aspect error before reaching the first compute call.

## Recovery

Removed the browser routes and reloaded the normal player. Both workers started without the diagnostic globals. Loaded slot 4 in Dan's Crypt, restored the test window's full 1200 × 808 viewport and checked the 1200 × 680 game area at 4×. The rate indicator showed 44 FPS, with no error dialog. No player or renderer change was required.

## Verification and future profiling

Restrict counters to copyTextureToBuffer, copyBufferToTexture and copyTextureToTexture in a disposable worker. Invoke the original first and keep exceptions from collecting statistics separate from real WebGPU errors. Restore wrapped methods in a finally block.

- A separate mock encoder accepted a no-argument compute pass, a render pass and all three copy directions and restored its original methods.
- Ran an isolated Deno WebGPU check with a 64 × 16 image. The compute and render passes completed, four copies were counted, all 1,024 pixels matched and validation returned no error. The original methods were restored.
- Keep this probe out of the shipped application. Results for the interrupted interval were discarded. A small offscreen validation does not measure game timing.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
