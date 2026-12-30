# Assemble the Ad Hoc callback and decode Allegrex operands

## Problem and change

The Ad Hoc callback regression encoded each test instruction as a raw word. The existing assembler could write PSP syscall stubs and resolve labels. It lacked named general registers, raw `lui` immediates, and numeric branch and jump targets needed to express this callback directly. The callback and its syscall delay slot now use MIPS assembly. The assembler accepts conventional register aliases and labels, reports unresolved labels, and supports the scalar operands emitted by the disassembler.

The disassembler now prints the actual immediate for `lui`, branch and jump addresses, syscall codes, memory offsets, scalar coprocessor operands, and VFPU sizes, prefixes, masks, constants, and register names. It derives VFPU notation from the same register mapping the CPU uses. Operand corrections for linked memory instructions, widened and packed vector operations, and matrix transforms change the displayed syntax. [PPSSPP scalar disassembly](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/MIPS/MIPSDis.cpp) · [PPSSPP VFPU disassembly](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/MIPS/MIPSDisVFPU.cpp) · [Jpcsp Allegrex formatting](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/Common.java#L684)

## Verification

- The four new tests initially failed at named registers, the shifted `lui` value, unresolved VFPU placeholders, and an unresolved bitfield size. The fixed tests check exact encodings through round trips and sample all 258 opcode names in the Allegrex table. The focused run passes all 49 tests, including the assembled callback crossing a real guest syscall in JavaScript dynarec, interpreter, and Wasm.
- The build, 1,561 unit tests, and 14 local server tests passed. The nested callback, linked load/store, VFPU prefix, vector branch, matrix, and half-immediate PSP captures passed on all three engines. The pinned HLE inventory is unchanged.
- The pinned PPSSPP sources were available locally. The web viewer could not open the pinned source URLs directly, and the raw Jpcsp source supplied the expected branch and VFPU formatter behavior.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
