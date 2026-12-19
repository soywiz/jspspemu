# CPU backends

The browser's **CPU backend** selector offers the interpreter, JavaScript dynarec and experimental WebAssembly dynarec. It remembers the selection and restarts the current game when changed. JavaScript is the default. Minifire and Compiler Performance are available in the sample list. Launch Compiler Performance and press Cross (`S` on the default keyboard mapping) to start the benchmark.

On a cross-origin isolated page with worker rendering support, the browser runs the CPU and GE in separate workers by default. `npm run serve` supplies the necessary headers for local development. **Developer tools → Use workers when available** controls that preference. Save your progress before applying it with **Reload player to apply**. Browsers and hosts without those capabilities use the main thread.

## WebAssembly prototype

The dynarec translates bounded regions of integer code with a single backward conditional branch and its delay slot. It emits one WebAssembly module per eligible loop and compiles it with `WebAssembly.compile`. An interpreted version of the loop can run in slices pending compilation. The JavaScript dynarec handles code outside these loops. With the default `FastMemory`, PSP RAM lives in a `WebAssembly.Memory` buffer. JavaScript reads it through the existing typed-array views. The GE uploads draw data to WebGPU buffers. Translated loads and stores check guest addresses and access the same buffer directly. One reserved page holds a copy of the active thread's integer registers for each synchronous Wasm call. Other memory implementations use the existing JavaScript accessors through imports. Cache invalidation drops overlapping Wasm loops and JavaScript functions.

### Compiler Performance results

Each value is the median of three fresh page runs in headless Chromium 156 on Linux with SwiftShader. The sample ran at its default 222 MHz setting. Wall time runs from the Cross key press to detection of the final score on the canvas. Long tasks come from the browser's Long Tasks API over that interval. JS compilation includes time spent discovering and generating functions and creating the JavaScript callable. Emission and linking are synchronous. The elapsed time for an asynchronous Wasm compile also includes time waiting for the browser to deliver its completion.

| Metric | JavaScript dynarec | Wasm with shared guest RAM |
| --- | ---: | ---: |
| Sample's overall score | 3,519 ms | 3,991 ms |
| Wall time | 4.33 s | 4.70 s |
| Total JS compilation | 222.8 ms | 191.1 ms |
| Longest individual JS compilation | 11.1 ms | 6.3 ms |
| Long tasks of at least 50 ms | 25 | 26 |
| Longest browser task | 675 ms | 633 ms |

Wasm emitted 34 modules in a median of 2.6 ms total, linked 16 in 0.8 ms total, and executed about 1,509 loop invocations with direct guest RAM access per run. An earlier three-run trial using JavaScript imports for guest memory took 12.47 s and recorded 102 long tasks. In that trial, `read32` took 861 ms in one Wasm run. With shared RAM, its median was 135 ms. The current JS dynarec still finishes the sample faster overall. The hybrid reduces the longest individual compilation, while the number of long browser tasks is similar. Those tasks cover guest execution, rendering, scheduling and compilation together.

Each translated loop stays within its own module across guest iterations. Grouping functions can help when it turns JavaScript-dispatched calls into Wasm calls and lets more guest state stay in Wasm. A shared table can also link eligible compiled targets across modules. Compiling larger groups can increase the initial delay before a compiled target is available. The measurements here cover loop translation and shared RAM. Hot call chains warrant their own benchmark.

Minifire rendered and alternated framebuffers in all three modes, including at a simulated host refresh of 120 Hz. The deterministic display regression dispatches exactly 120 guest vblanks in two seconds at both 60 and 120 Hz.

## JavaScript control flow

The JavaScript dynarec compiles a contiguous region from the current PC, up to 128 instructions or two local backward branches. A branch and its delay slot stay together. The compiler follows fallthrough and links branches within the region. A distant target is compiled on demand.

A call's return address or a cached entry normally starts a separate region. If a short loop crosses that boundary, the compiler keeps the loop together so each iteration can run in JavaScript without returning to the CPU dispatcher. A thread resuming at an uncached interior PC can still compile a short overlapping region. The cache tracks the extent of each region so a write followed by an instruction cache invalidation also discards overlapping translations.

The dynarec builds a control-flow graph from basic blocks, preserving the code that runs only on a taken branch. The relooper orders strongly connected components, emits single-entry cycles as native loops, and repeats that analysis inside loop bodies. Branch arms with private block sequences become `if`/`else` sections. Other forward edges use labeled blocks. A loop and `switch` dispatch only the remaining multi-entry components and exceptionally deep cyclic regions.

The table compares the JavaScript dynarec at `8903c41` with the new relooper. Each column is the median of five alternating fresh-page runs of `compilerPerf.pbp` at its default 222 MHz setting, using the same headless Chromium and SwiftShader setup. Generated function counts and source size include the full page session. Wall time and long tasks cover the benchmark from the Cross press to the final score on the canvas.

| Metric | Previous relooper | Structured relooper |
| --- | ---: | ---: |
| Sample's overall score | 3,337 ms | 2,973 ms |
| Wall time | 4.08 s | 3.49 s |
| Total JS compilation | 191.2 ms | 188.5 ms |
| Generated functions with `switch` | 294 | 8 |
| Generated function source | 3.68 million characters | 1.93 million characters |
| Long tasks of at least 50 ms | 25 | 25 |

Wall time fell by 14.5% and the sample's score by 10.9%. Total compilation time and the number of long tasks stayed close to the baseline.

## Comparison with PPSSPP and Jpcsp

- **Branch delay slots.** PPSSPP saves a register jump's destination before executing a delay instruction that can overwrite the source register. jspspemu's JS dynarec now does the same for `jr`, and both modes clear the target's low two bits. Branches inside delay slots and `jalr` with a link register other than `ra` still need separate coverage. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/Interpreter.cpp#L340-L382) · [PPSSPP IR dynarec](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/IR/IRCompBranch.cpp#L398-L454)
- **VFPU memory and prefixes.** Both references account for the row or column encoding of `lv.q`. jspspemu transfers raw words in both CPU modes to preserve NaN payloads. PPSSPP also rejects misaligned quad loads and models instruction-specific prefix behavior, including the final matrix row for `vmzero`. jspspemu still lacks those alignment checks and matrix prefix semantics. Several decoded VFPU instructions, such as `vcmp` and `vdiv`, also lack interpreter handlers. [Jpcsp VFPU](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3412-L3431) · [PPSSPP VFPU](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/InterpreterVFPU.cpp#L243-L303) · [PPSSPP matrix initialization](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/InterpreterVFPU.cpp#L362-L432)
- **Instruction cache.** Jpcsp checks code blocks that overlap an invalidated range. jspspemu now invalidates overlapping blocks when notified, but its guest `cache` opcode is still a stub. A game using the instruction directly can therefore leave stale dynarec code. [Jpcsp runtime](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/compiler/RuntimeContext.java#L1374-L1446) · [PPSSPP cache opcode](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/Interpreter.cpp#L160-L193)
- **Timing.** PPSSPP deducts an instruction-cycle budget at block exits and schedules display events on the emulated clock. jspspemu now derives vblank from elapsed PSP display time. The CPU's `checkCycles` routine is still a stub, and long guest routines can hold the JavaScript thread until a syscall or return. A CPU execution budget deserves its own measurement before broadening translation coverage. [PPSSPP branch cycle accounting](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/IR/IRCompBranch.cpp#L102-L140) · [PPSSPP display timing](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/HLE/sceDisplay.cpp#L1008-L1022)

## Verification

Run `npm test` for the JavaScript dynarec, `npm run test_interpreted` for the interpreter, or `npm test -- --wasm` for the hybrid integration runs. The added regressions exercise register jumps, an asynchronously compiled Wasm loop and the 60/120 Hz vblank cadence.
