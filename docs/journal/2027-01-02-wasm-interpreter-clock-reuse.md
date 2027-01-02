# Reuse the guest clock in Wasm's interpreted dispatch loop

## Reproduction

On Chrome, restored the European Logan's Shadow deck fight at guest VBlank 6,410 and held the right trigger. Used Apple WebGPU at 2×, xBRZ, dedicated CPU, GE and Wasm compiler workers, and ordinary demand compilation from the local checkpoint. This input reproduced the interval at about replay VBlank 234. A 300-VBlank control peaked at 101.28 ms at that point. Repeating the restore in the same browser session reduced that interval to 46.59 ms.

A separate instrumented cold run recorded a 119.66 ms interval at VBlank 234. V8 sampled about 109 ms in CPU thread execution, including 19 ms of interpreted execution and 13 ms preparing Wasm regions. The GE worker spent 111 ms idle. The compiler worker spent about 57 ms compiling 74 requests. The CPU and compiler timings overlap. A stale profiling harness failed to attach to the current compiler. The updated harness distinguished the CPU and GE activity in the same interval.

Changing from 24 to 12 or 48 regions per batch, using 0.6 or 2 ms CPU slices, and adding a second compiler worker each left the late peaks at approximately 100–107 ms. An experiment limiting memory access grouping to the next compiled entry moved the timing only slightly and also moved the warm interval to a different guest VBlank. A separate direct exit-sequence emitter showed no additional benefit in the Type-0 comparison. Both emission experiments stayed outside production.

## Change

An interpreted instruction in explicit Wasm mode now charges one cycle through the same cycle accounting used by compiled blocks. The dispatch already has the guest clock. It determines host deadline accounting once for that thread step and reuses both values while waiting for Wasm code. Instructions still fetch the current guest word and check the same timer deadlines and FPU/VFPU hazards. A nested dispatch captures its own arguments.

## Verification

Chrome trials changed only how the interpreted fallback charged its cycles. Every trial started a new browser context, restored the same local game state and compiled guest code on demand.

| Route | Matched controls | Reused clock |
| --- | ---: | ---: |
| Type-0 first fight, longest interval at 4× | 250.58–252.96 ms | 241.89–243.13 ms |
| Logan's Shadow deck, late interval at 2× | 101.56–103.38 ms | 94.19–99.19 ms |
| Logan's Shadow deck, whole 360-VBlank replay | 55.49–55.55 FPS | 55.52–55.70 FPS |

The Type-0 captures matched byte for byte. All runs preserved their presentation counts and recorded zero JavaScript dynarec compilations and zero Wasm failures. In the Logan's Shadow trials the opening interval increased from 207.76–212.56 ms to 222.10–227.96 ms, then the second interval shortened. The local saving in the later interval does not establish a general first-frame improvement.

The new test failed on the parent with 67 guest clock lookups and passed with one lookup. It runs 64 additions and a return with its delay slot while compilation is pending, then checks the result, exact COP0 count and JavaScript compilation counter. All 194 focused Wasm unit tests passed.

A second Chrome comparison used the bundled workers. The worker diff contained the cycle accounting change and the build timestamp. Both Type-0 controls reached 354 ms, and the two candidate runs reached 245–246 ms with 118 presentations each. In a separate 600-VBlank Logan's Shadow replay, the late interval was 164.94 ms with the control and 94.52 ms with the change. The two runs delivered 598 presentations at 55.95 and 57.32 FPS respectively. The size of the gain varied between the two replay series. The tests cover these routes and settings.

The build, 1,838 unit tests, 15 local server tests and eight PSP CPU, interrupt and scheduling fixtures per backend passed. The fixtures ran with explicit Wasm and with the interpreter.

## Execution metadata

- Date 2027-01-02 (CET)
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
