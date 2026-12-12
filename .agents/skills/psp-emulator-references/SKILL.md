---
name: psp-emulator-references
description: Locate and cross-check PSP CPU or GPU behavior in PPSSPP, Jpcsp, and hardware-tested PSP samples. Use when debugging jspspemu compatibility, graphics, or Allegrex instructions.
---

# PSP emulator references

## Find the active code paths

1. Reproduce the issue with a PBP, ELF, or autotest. Identify the GE command, GU constant, or Allegrex mnemonic involved. For a known SDK demo, read its source to identify vertex formats, transform modes, and relevant commands. [PSP SDK samples](https://github.com/pspdev/pspsdk/tree/master/src/samples)
2. Search both projects using the hardware name and implementation aliases. Start at the opcode dispatch or GE primitive and follow it to the code that transforms or writes the result. Record the upstream revisions with `git rev-parse HEAD`. [PPSSPP](https://github.com/hrydgard/ppsspp) · [Jpcsp](https://github.com/jpcsp/jpcsp)
3. Check the mode that the repro actually uses. Compare through-mode and transformed vertices for GPU draws, or interpreter and recompilation paths for CPU instructions. Look for measured behavior in `data/pspautotests` and upstream regression tests when the implementations differ.

| Area | PPSSPP | Jpcsp |
| --- | --- | --- |
| GE rectangles | `GPU/Common/SoftwareTransformCommon.cpp` and `GPU/Software/Clipper.cpp` | `src/jpcsp/graphics/VideoEngine.java` and `src/jpcsp/graphics/RE/software/` |
| CPU and VFPU | `Core/MIPS/Interpreter.cpp`, `Core/MIPS/InterpreterVFPU.cpp`, and `Core/MIPS/IR/` | `src/jpcsp/Allegrex/Instructions.java`, `VfpuState.java`, and `compiler/` under `Allegrex` |

With the checkout paths in `ppsspp` and `jpcsp`, start a rectangle investigation with these searches.

```sh
rg -n 'GE_PRIM_RECTANGLES|ExpandRectangles|ProcessRect|RotateUV' "$ppsspp/GPU"
rg -n 'PRIM_SPRITES|flippedTexture|isVertexDiscarded' "$jpcsp/src/jpcsp/graphics"
```

## Reproduce the sprites comparison

- The SDK's `gu/sprite` demo is bundled as `data/samples/sprite.pbp`. It clears in through mode and draws the rotating torus with `GU_SPRITES` and `GU_TRANSFORM_3D`. [Demo source](https://github.com/pspdev/pspsdk/blob/master/src/samples/gu/sprite/sprite.c)
- PPSSPP's `ExpandRectangles` and `ProcessRect` show how projected diagonal endpoints form a screen-aligned rectangle with the second endpoint's depth and color. Jpcsp's `PRIM_SPRITES` case documents how the endpoint order and screen Y direction determine the UV swap. [PPSSPP transform](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/GPU/Common/SoftwareTransformCommon.cpp#L1048) · [PPSSPP software clipping](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/GPU/Software/Clipper.cpp#L125) · [Jpcsp sprite handling](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3049)
- Capture a reference frame with PPSSPP's software renderer. This command works with the Linux release's `PPSSPPHeadless` v2.0. The sample loops, so use an emulated time limit. [PPSSPP releases](https://github.com/hrydgard/ppsspp/releases)

```sh
PPSSPPHeadless --graphics=software --timeout-emulated=0.75 --timeout-wall=10 \
  --screenshot-at=0.25:/tmp/psp-sprites-reference.png data/samples/sprite.pbp
```

- Open `/#samples/sprite.pbp` in the local jspspemu player and compare frames at a similar phase of the animation. Check sprite alignment separately from rasterization details. For an automated check, use a rotated perspective transform and assert the resulting four corners, depth, and UVs. Record which emulator, renderer, or physical PSP produced each result.
