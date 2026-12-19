# Read VFPU dot operands directly during Up gameplay

## Problem

The 3D tutorial in Disney•Pixar Up (Spain) stayed well below 60 FPS. Sampling guest code at cycle checks showed two busy loops with eight consecutive VHDP.Q instructions per iteration. The main PSP thread occupied over 900 ms per second, with only about 10 ms spent waiting for graphics. More changes to the movie decoder or the GE would miss this bottleneck.

## Change

In fast mode, unprefixed VDOT and VHDP now read float registers directly and write the result only after all inputs have been read. VHDP substitutes one for the final source component. The matrix and dot paths share the denormal input rule. Prefixed inputs, cancellation, tiny results and non-finite arithmetic still go through the existing bit-aware path. Accurate mode is unchanged.

I checked the last-lane rule against PPSSPP `Core/MIPS/InterpreterVFPU.cpp` at `cde820ca0632f70551369189e8f29146da5858c1` and Jpcsp `VfpuState.java` at `00ac4d6daedd89c0492093ae83fb0d3d819af414`.

## Verification

- With PC sampling disabled, I restored isolated slot 5 without input and compared guest seconds 274–283. The baseline ran at 34.31 FPS (57.25% speed). The final build with the same timing probes ran at 44.22 FPS (73.76%). A separate experiment also changed moves and byte packing. Those changes are excluded here to isolate the dot product gain.
- The regression failed before the change because the ordinary dot product went through scratch conversion. It now covers transposed and overlapping operands, the ignored NaN lane, a denormal multiplied by a large value, source swizzling and destination masking.
- Build, 307 unit tests, server checks and all 33 VFPU PSP fixtures passed with JavaScript, the interpreter and WebAssembly. The default tests exercise accurate arithmetic and the new unit test selects fast mode explicitly.

## Remaining risk

The fast mode still rounds differently from PSP hardware on some finite inputs. The measured scene still runs below full speed, so the game remains in the slow group.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
