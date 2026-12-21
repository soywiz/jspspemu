# Read single VFPU lanes directly in fast arithmetic

## Problem

The first firefight in Resistance: Retribution (Europe) issued 898,875 VFPU multiplies and 993,291 adds or subtracts in a 12-vblank sample. At least 761,180 operations were unprefixed scalars. Each went through vector register maps, swizzle checks, scratch space and prefix handling.

## Change

In fast mode, read the two scalar registers before writing the destination. The seven-bit register number is the index for a single lane. Keep signed input zero on flush and use the existing result conversion for NaN signs and underflow. Any active prefix or wider vector retains the vector path. Compare the scalar addressing in [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L589-L604) and result handling in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L2092-L2139).

## Checks and limitations

- The new test initially failed in the vector swizzle helper. It compares 800 results bitwise with accurate mode, including aliases, subnormals, infinities and NaNs, then checks a masked write and prefix consumption. Build, 479 unit tests, two server checks and 33 VFPU PSP fixtures on each of JavaScript, interpreter and Wasm passed.
- A separate register file in the running Chrome worker executed 400,000 multiply and add/subtract pairs. After warmup, alternating the two compiled implementations took 17.91–18.38 ms before and 10.19–11.22 ms after, with the same checksum. Testing a global debug switch on every instruction distorted this measurement (72–85 ms).
- Holding fire after loading slot 2 at 4× gave 73 then 90 presentations in 5.102 s across launches. A longer comparison switching the two methods in one worker gave 113 vs 111 vblanks across three 3.2 s windows per method. There is no reliable game-wide gain yet. The later loss of texture detail at the window needs separate investigation.
- A depth probe followed by a full read was also expensive. Trying one full download or a narrower depth download cut the measured read time from about 3.9 to 2.6 or 1.8 ms per frame, but presented 172 or 170 frames versus 185 for the original over 12 s each. Neither experiment shipped.
- A temporary profiler left a host callback on the thread manager and prevented a test save from persisting. Removing the hook allowed slot 2 to save and reload after a cold launch. No save format change.

## Screenshots

Rotterdam, slot 2 at 4× with R held. The companion and gunfire advance at slightly different times in these live runs.

![Before, Rotterdam window during the first firefight](./images/2026-12-21-resistance-scalar-vfpu/before.png)

![After, Rotterdam window during the first firefight](./images/2026-12-21-resistance-scalar-vfpu/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
