# Check Wasm compilation across instruction operand variants

## Verification

The dispatch audit generated up to twelve distinct words per instruction name using three operand patterns and four combinations of the two VFPU size bits. It retained only words that decoded to the intended instruction. Each ordinary word started its own region. Non-branch words were also tried in a `jr ra` delay slot. The audit compiled both the shared SIMD and the scalar memory-bus configurations.

| Placement | Distinct words | Compiled in each configuration |
|---|---:|---:|
| Ordinary | 2,489 | 2,450 |
| Delay slot | 2,168 | 2,129 |

Both configurations skipped the same 39 words, covering `DBREAK`, `HALT`, `DRET`, `MFDR`, `MTDR`, `MFVME` and `MTVME`. The interpreter's `DBREAK` host debugger behavior remains covered by the test that checks explicit Wasm mode generates zero JavaScript regions. The other six names have no general Allegrex interpreter implementation in this project. The Media Engine handles its own `HALT` separately. PPSSPP treats main-CPU `HALT` as illegal, and Jpcsp treats `MFVME` and `MTVME` as Media Engine operations. [Wasm dispatch tests](../../test/cpu/cpu_wasmTest.ts) · [Media Engine](../../src/core/media_engine.ts) · [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/Interpreter.cpp) · [Jpcsp instruction implementations](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/Allegrex/Instructions.java)

The audit checks acceptance by the compiler and WebAssembly validation. Instruction results, scheduler timing and branch hazards are covered by the existing unit and PSP hardware fixtures.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
