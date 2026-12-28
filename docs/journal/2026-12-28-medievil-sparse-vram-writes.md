# Keep sparse VRAM word stores in Wasm during camera changes

## Investigation

At normal speed in Chrome on a MacBook M1 Max, a warm 4× replay of Dan's Crypt slowed from about 60 FPS to 54 FPS in Wasm and 51 FPS in the JavaScript backend across vblanks 31–90. Replaying a separate Graveyard checkpoint with shoulder-button camera turns held 60 FPS once warm. Both checkpoints still had long frames immediately after a cold restore.

The CPU profiles covered the first 120 vblanks of the crypt route. Waiting for the GE in `sceGeListUpdateStallAddr` accounted for 240 ms of samples in Wasm and 236 ms in JavaScript. Wasm region decoding and emission took about 12 ms in the warm pass. A second trace found about 610,000 word stores that made a host bus call because the written address did not extend the active contiguous range. Many wrote at intervals of 8 or 16 bytes.

## Change

Track the pending words within one aligned 128-byte span with a 32-bit mask in the existing Wasm scratch area. A store can set a bit for an address inside the span after checking the live GE page flag. Publish only the runs represented by the mask before yielding or calling the memory bus. Switching spans, translated addresses and pages owned by the GE still use the bus. The same range metadata reaches the renderer and save state machinery.

## Verification

- The regression covers a skipped word, adjacent writes after a gap, the last bit of the mask, a write in the next span and a return delay slot. It failed on the previous build because the second sparse store left Wasm and published the range too early. The existing tests still cover GE ownership changing between accesses and publication before the bus reads the same data.
- In paired 180-vblank replays at 4× with turbo, the warm route took 2.365–2.406 s before and 2.338–2.342 s after. The cold route took 3.078–3.086 s before and 3.016–3.044 s after. At normal speed, warm timings overlapped at 3.029–3.080 s before and 3.008–3.046 s after.
- Tested filling every vacant Wasm table slot with a function that exits without consuming guest cycles. This removed the explicit empty-slot check in the dispatcher. It left the warm normal-speed timing in the same range, so the existing table dispatcher remains in use.
- The build passed 1,129 unit tests, 12 web server checks and 11 selected PSP cases in Wasm mode. These cover loads and stores, delay slots, VFPU prefixes, translated eDRAM, transfers and depth precision.

This improves warm turbo throughput on the measured route by about 2%. Dips at normal speed and cold-restore pauses remain.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
