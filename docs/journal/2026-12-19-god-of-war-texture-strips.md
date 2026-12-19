# Sample overlapping framebuffer strips on the GPU

## Problem

The Attica fight builds a 512 × 64 RGB565 texture at 0x04161800 with a pitch of 1024 pixels. Seven successive targets move right by 64 pixels each. The complete-snapshot lookup rejected the partially overwritten targets, causing seven synchronous downloads per texture. Eight snapshot buffers also ran out before all of the strips could be sampled.

## Change

The fallback for padded textures uses pending VRAM ranges to select disjoint, complete rows of the matching pixel format and stride. It merges vertical runs into rectangular copies from the existing expanded color buffers. Incomplete rows still come from memory. Saved display transfers use the same rectangles when materializing texture bytes. The buffer pool grows on demand up to 16 allocations (21.25 MiB). The measured peak in this scene was 14.

## Investigation and verification

- The overlapping-strip regression failed to find a resident source with the old lookup. It now checks three source and destination rectangles, the preserved rows at the top and bottom, save-state pixels and the lifetimes of overwritten buffers. The pool test failed at the earlier limit and covers reuse at the new cap.
- The build, 256 emulator tests, the isolated-server test and five PSP graphics cases passed (lines, blend565, blocktransfer, copy and depal).
- The instrumented 2× JavaScript combat replay eliminated the repeated 131072-byte texture miss and its seven readbacks. Raising the pool alone had previously moved the waits into synchronous downloads. With both changes there were two synchronous downloads per presented frame and no mapped waits in the measured interval. Warm samples with the larger diagnostic pool reached 18–20 FPS. The production limit produced 16–19 FPS with other checks running on the host. Timing varies with host load and warm-up.
- WebAssembly at 480 × 272 still spent about 840 ms per second in the main guest thread before the strip change. A temporary direct-RAM and simplified-FPU build approached real time but stayed near 15 presentations per second before the graphics fix. Neither CPU shortcut is included.
- Further work is needed for the two remaining downloads on a 33-row draw with a much larger scissor. The GPU path deliberately leaves mixed-format or incomplete strips to the existing memory fallback.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
