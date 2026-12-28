# Omit unused light uniforms in the Spider-Man 3 tutorial

## Investigation

Loaded the locally installed European Spider-Man 3 from slot 1 in an isolated Chromium session. The renderer used 4× and the JavaScript CPU backend. Slot 2 was empty in this profile. Restoring slot 1 resumed near vblank 8787. The probe applied the heavy attack through the controller input.

A 5.26-second sample advanced 153 guest vblanks and presented 151 frames. The CPU spent 1,001 ms in `Atomics.wait` across 453 synchronous GE enqueues. No other synchronous GE command occurred during this sample. A CPU and GE worker profile at the same save point had no synchronous canvas downloads and showed time in the VFPU compare and matrix paths as well as time blocked on the GE.

## Worker timing

Joined enqueue timestamps across the two workers by mailbox sequence. In a separate sample of 411 enqueues, 920 ms elapsed between posting the messages and entering the GE processor. Handling the messages until publishing replies took 9.4 ms, including 2.5 ms for copying runnable lists. Waking the CPU after publishing replies took 10.4 ms. Median delivery latency was 0.53 ms and its 90th percentile was 6.05 ms.

These intervals include work the GE was already doing before dispatch. The delivery time alone cannot identify the part of that work responsible for the delay.

Forcing the GE to yield after every draw tested whether its immediate continuation starved enqueue messages. The test restored the same state each time and timed 126 guest vblanks across six alternating windows. The median was 4,650 ms with the existing scheduling and 4,668 ms with unconditional yields. Median blocked enqueue time was 830 ms and 833 ms, respectively, across 378 enqueues in each window. The scheduler retains its conditional yield.

A second trace matched active GPU worker call intervals to the waiting CPU enqueues. Of 946 ms waiting to enter the processor, 829 ms overlapped list execution, including 574 ms inside the WebGPU renderer. These intervals are nested. The detail trace captured about 1,340 draw batches per presentation. A sample of the busiest transfers showed thousands of lit draws with every individual light disabled. The shader still uses material and global ambient terms for those draws.

## Change

The renderer writes a disabled flag and skips decoding and packing the other uniforms for each unused light. It still packs all values for enabled lights and for either light selected for environment mapping. That mapping reads light position, type and kind even when the light is disabled. The shader, guest GE state and save format use their existing layouts.

PPSSPP skips disabled lights when it prepares illumination and computes shade-map coordinates from the selected light registers separately. Jpcsp also gates lighting by the enable flags and reads the selected light registers in its shade-map path. [PPSSPP software lighting](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Software/Lighting.cpp) · [Jpcsp vertex shader](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader-common.vert#L197-L205)

## Verification

- The new regression first saw 24 light vectors where the shader only needed nine. It now checks one enabled light, transition to a disabled light, and environment mapping using a disabled light without changing its type or position. The build, 874 unit tests, 12 serving tests and four PSP fixtures for lighting, shade mapping, specular and transform passed.
- Alternated the implementation paths in the same Chromium worker over eight replays of 126 guest vblanks each. The first prototype reduced the median from 4,411 ms to 4,334 ms, about 1.8% higher throughput. Median synchronous wait fell from 923 ms to 855 ms across 378 enqueues. The canvas captures from the two runs were byte-identical.
- Replayed both paths again with the built worker. Three windows had two fewer rendered frames and six fewer enqueues, so timing medians use the nine windows with the same 378 enqueues. The final implementation reduced the median from 4,287 ms to 4,218 ms, or 1.6% higher throughput. Median synchronous enqueue wait fell from 855 to 804 ms. Matched captures were byte-identical.
- Spider-Man 3 remains in the slow category. This replay still advances the guest at about half of nominal speed. The result covers the opening encounter and keeps the normal lighting and shade-map regression coverage for other games.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
