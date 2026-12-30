# Accept forward GE stall updates until rendering completes

## Investigation

WipEout Pure updates the active display list hundreds of times per guest vblank. The shared register accepted forward updates while the GE encoded a draw. It closed as soon as the draw function yielded, even though the next GE command still waited for rendering to complete. Further updates had to wait for a reply or cross the ordered port. Earlier experiments with longer polling and a shared register for lists already parked at a guest stall produced no repeatable throughput gain. [Parked stall comparison](2026-12-30-wipeout-pure-parked-stall-trials.md)

PPSSPP updates the selected list's register and defers command processing to its syscall boundary. Jpcsp updates the register under its GE lock. The browser protocol needs to protect the same list identity and apply updates before the GE resumes command fetch. [PPSSPP stall syscall](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/HLE/sceGe.cpp#L473-L486) · [Jpcsp stall syscall](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceGe_user.java#L634-L648)

## Change

Keep the shared register open for the current list while its render barrier is pending. Apply the last address and the published VRAM ranges before restarting command fetch or processing the next ordered request. Backward updates and release still pass through the ordered port. FINISH keeps its existing path.

## Verification

Replayed the European Vineta K FEISAR save at guest vblank 4,283 with identical input, split workers, dedicated Wasm, 4× Apple WebGPU, xBRZ and no post-processing. Each row compares the second replay in each browser process. The WebKit 480-vblank screenshots from the first replays matched pixel for pixel.

| Browser and guest vblanks | Control FPS | Candidate FPS | Control and candidate p95 vblank intervals |
| --- | ---: | ---: | ---: |
| WebKit, 480 | 32.30 | 36.73 | 34.8 and 34.4 ms |
| WebKit, 360, first pair | 27.69 | 32.57 | 44.8 and 36.6 ms |
| WebKit, 360, second pair | 30.85 | 32.29 | 39.7 and 39.1 ms |
| Chrome, 480 | 38.26 | 40.92 | 30.6 and 30.4 ms |

The 480-vblank WebKit repeat spent 8.53 seconds in the three stall-update paths on the control and 3.69 seconds on the candidate. A portion of that time shifted to VRAM requests. Instrumentation of two separate 270-vblank candidate runs captured 782 halfword reads, with about 0.30 seconds in ordered-port delivery and 4.62 seconds in the GE handler. This identifies the remaining synchronous dependency. First-restore FPS varied across builds and browser processes. All runs compiled zero JavaScript regions and reported zero Wasm failures. WipEout Pure remains below full speed at 4×. Installed Safari remains unverified.

Both regression cases failed on the previous implementation and all 284 focused GPU tests passed with the change. They exercise a forward update after the draw callback returns, delivery at barrier completion, and draining shared writes before a backward update. The tests also check that the latch is closed before FINISH and preserves gaps between VRAM writes. The production build, 1,604 unit tests, 14 server checks and 22 PSP GE, display-list and signal cases on the Wasm backend passed.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
