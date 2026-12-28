# Share save slots between CPU backends

## Problem

The slot key included the CPU backend. [An earlier experiment](2026-12-21-save-state-backend-compatibility.md) also showed that dropping the suffix was insufficient. Wasm launches owned differently sized RAM buffers and, in worker mode, used a Wasm allocation to hold general-purpose registers.

## Change

Save each executable and slot to one file. Keep Wasm memory layouts and register scratch owned by the active runtime. Persist guest RAM and ordinary register views, and copy registers to Wasm scratch when executing a compiled loop. For older states, restore the logical guest bytes and register words from the backend-specific buffers, including files that anchored the register bytes through the old Wasm memory object.

The common slot wins when it exists. Otherwise all backends prefer the same legacy file in JavaScript, Wasm, interpreter order, looking in the per-game directory and the old flat directory for each. Legacy files are left in place.

## Verification

- The unit suite round-trips one file through JavaScript dynarec, Wasm, interpreter and JavaScript again. It checks the next guest instruction, GPRs, FPU and VFPU bits, RAM, the destination configuration, and the common slot path. Separate fixtures exercise old Wasm RAM padding and per-thread register buffers.
- Chrome reopened the same pre-existing MediEvil Resurrection save with all three backends, both workers and 4× rendering. It also wrote a new common-format file in an isolated Memory Stick directory and restored the same vblank from that file with Wasm and the interpreter. The interpreter restored and advanced guest execution, but presented only one image in the ten-second observation window. One earlier attempt hit an invalid instruction during the interpreter’s startup before restoration.
- Replayed the same analog inputs around the crypt doorway. A warm JavaScript run presented 454 frames in 7.777 s (58.38 FPS). The warm experimental Wasm run presented 456 frames in 28.559 s (15.97 FPS). Full 60-vblank windows ranged from 0.999 to 1.099 s in JavaScript and 3.590 to 4.066 s in Wasm.
- Separate JavaScript instrumentation found that generating blocks took 173 ms over the first 120 vblanks of a colder moving replay, and 9.7 ms over the same part of a warmed replay. The synchronous GE stall update still took about 295 ms in both moving replays. Code generation explains part of the cold dip. The warm dip also includes additional work in the game and resource threads.
- The final build passed 1,107 unit tests and 12 web server checks. Five PSP cases covering load/store, delay slots, FPU, VFPU prefixes and mirrored VRAM transfers passed with each backend.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
