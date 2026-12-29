# Compile homogeneous VFPU transforms and small matrices in Wasm

## Change

Native Wasm already covered quad matrix multiplication and ordinary triple and quad vector transforms. The same dot-product emitter now handles pair and triple matrix multiplication, ordinary pair transforms and homogeneous transforms with two, three or four output lanes. A homogeneous transform adds the last matrix component as the product with an implicit one. The emitter computes every output before writing back to aliased registers. The existing VFPU helper handles active prefixes, exceptional results and the accurate execution mode.

PPSSPP derives the implicit coordinate from the matrix and input dimensions and applies VFPU prefixes to the final dot. Jpcsp has separate handlers for the ordinary and homogeneous sizes. The PSP hardware captures cover both forms, including signed zeros and matrix layouts. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1662) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3141)

## Verification

The new delay-slot test originally reported host calls for ordinary inputs. It now checks that all six newly compiled forms stay within Wasm for ordinary inputs and still match the interpreter with aliased registers, active prefixes and infinity. It also checks that single-element matrix multiplication still reaches the existing helper. The quad transform regression now requires both ordinary and homogeneous operations to stay in Wasm for its normal case.

In Node, each workload ran 650,000 instances of one operation in a compiled guest loop. Compared builds produced the same sampled register bits. Median wall times over five warm runs were as follows.

| Guest instruction | Previous Wasm blocks | Native operation |
| --- | ---: | ---: |
| VMMUL.P | 33.6 ms | 5.1 ms |
| VMMUL.T | 63.6 ms | 9.7 ms |
| VTFM2.P | 28.0 ms | 3.7 ms |
| VHTFM2.P | 67.6 ms | 3.5 ms |
| VHTFM3.T | 33.3 ms | 5.1 ms |
| VHTFM4.Q | 39.1 ms | 7.3 ms |

Driver 76 slot 4 replayed vblanks 13293–13593 at 4× with WebGPU, xBRZ textures and turbo. Warm controls called the JavaScript helper for 41,080 homogeneous quad transforms each. The native build called it once per replay. Both builds presented 297 frames per replay and compiled zero JavaScript regions. Warm controls took 5.315–5.516 s and warm native runs took 5.363–5.536 s. The game remains in the slow category. Its GE work still limits the tested route.

The web build passed, along with 1,246 unit tests, 12 serving tests and six PSP fixtures in both Wasm and the interpreter. The hardware fixtures covered matrices, signed zeros, generated NaNs, prefixes and vector operations.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
