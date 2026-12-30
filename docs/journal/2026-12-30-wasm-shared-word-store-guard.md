# Share the Wasm guard for isolated word stores

## Investigation

Replayed the European Juiced 2 race from guest vblank 12,495 with the dedicated Wasm compiler. In the first traced WebKit run, the second interval took 255 ms and included 102 compiler-worker emissions and about 721,000 interpreted instructions. The median round trip from a CPU request to the compiler's reply was about 29 ms during that interval. Graphics transfers, GPU waits and compilation overlapped. On the repeat restore, the longest interval was 43 ms.

The emitter put a copy of the coherent RAM guard and the fallback path in each isolated integer or scalar floating-point word store. The existing group emitter already guards adjacent loads and stores together.

## Change

Reuse the Wasm dispatcher's memory guard for isolated integer and scalar floating-point word stores in WebKit. Generated blocks pass the original guest address and raw word. The guard checks coherent RAM and aligns the address as the inline code did. Remaining accesses use the existing VRAM, scratchpad and device path. Keep the inline path in regions with a backward jump or branch, in delay slots, and in Chromium.

The first prototype added the RAM check to the existing VRAM helper. The grouped-access regression detected that this also bypassed a bus write when a group's range crossed a memory boundary. Routing compact stores through the dispatcher store import preserved the grouped fallback and its bus ordering. The unqualified prototype also ran the synthetic loop of 6.4 million isolated stores in about 10.9 ms in Node 25.8, compared with about 3.7 ms inline. The final compiler emits identical loop modules in that workload. A separate Chromium-policy comparison emitted exactly the same bytes as the baseline for the straight-line store case.

## Verification

A new regression compiles and executes 32 alternating integer and floating-point stores into two unaligned RAM aliases. It checks every stored word, including NaN bits, bus access order, the physical MMIO destinations and guest cycles. The previous compiler failed the size check at 2,528 bytes. The final WebKit module contains 992 bytes. All 179 focused Wasm unit cases pass.

Replayed 140 guest vblanks in headless WebKit and Chromium at 4× with WebGPU, xBRZ, dedicated CPU, compiler and GE workers, and post-processing off. The final runs presented 139 images in each first restore. All four paired first and repeat captures matched pixel for pixel in the game area. The compiler reported zero generated JavaScript regions and zero Wasm failures in every replay.

| Browser | Wasm emitted during the first restore | Worker emission time | Longest first-restore interval | Repeat FPS |
| --- | ---: | ---: | ---: | ---: |
| WebKit | 7.457 to 7.161 MB | 218.2 to 209.1 ms | 249 to 241 ms | 43.16 to 42.73 |
| Chromium | 7.469 to 7.485 MB | 273.8 to 275.0 ms | 310 to 314 ms | 50.52 to 46.87 |

The two WebKit traces emitted about 22,550 blocks each. The observed reduction in emitted bytes is about 4%. First-restore FPS was 38.11 and 37.75 in WebKit. The Chromium comparison retains the existing emission policy. Its warmed timing varied between separate processes. This route still has a visible cold pause and remains below 60 FPS. The measurements used headless WebKit.

The baseline browser bundles came from `da6bc557`. The final bundles included the unrelated HLE network update `0337f808`. The production build, 1,741 unit cases, 14 server checks, and six PSP fixtures passed with both Wasm and the interpreter. The fixtures covered LSU, LL/SC, instruction and data caches, branch delay slots and GE memory.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
