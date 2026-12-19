# Keep maximum blending on the GPU in the Kingdom Hearts courtyard

## Problem and investigation

After the prologue fix, the first playable area of Kingdom Hearts Birth by Sleep (Europe) still ran at about 18 FPS. Its 128 × 128 RGBA4444 effect used a 124 × 124 scissor. At 2×, blending could require over 5,000 copies of a 248 × 248 region per second just to compare the new color against the old one.

A trial that retained overlapping 16-bit surfaces reduced downloads from 48 to 29 per second but stayed around 19 FPS. The renderer still needed RGB565 edge rows to reconstruct an RGBA4444 surface. I discarded that change and measured the cost of the maximum operation separately.

## Change and limits

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L326-L331) can use native maximum blending. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L895) compares colors directly without multiplying by the blend factors.

In fast 16-bit mode, the fragment shader dithers the incoming color and converts each channel to four bits before WebGPU compares it to the existing color. This preserves the stored destination instead of dithering it again, so a channel can differ by one four-bit step. Precise blending, disabling fast 16-bit blending, protected channels and other RGBA4444 equations keep the previous path. Updated the developer panel tooltip. Some framebuffer downloads remain.

## Verification

- The new selection test initially returned no blend operation where it expected `max`. The WebGPU test checks two overlapping layers with and without a dither offset in both modes. The build, 311 unit tests, server checks, seven selected PSP graphics cases and nine standalone WebGPU edge tests passed.
- Restored the same isolated slot 3 at 2× without input. In the 12 seconds sampled between guest times 228 and 241, the mean rose from 18.08 to 29.66 presented FPS. Both runs advanced the guest clock at 100%.
- In the production player I switched fast 16-bit blending off and back on, closed the panel, walked to the next area and attacked the practice targets. The hit effects and movement ran at 29–30 FPS. There was a brief dip during the map transition. Moved the disc from `5. slow` to `ingame` based on this playable tutorial. Later battles remain unverified.

## Visual comparison

These are unedited captures of presentation 55 after restoring the same camera. The idle pose and scrolling help text can differ because fewer frames were presented per second in the original run. Presentation 3 was byte-identical across the two runs.

### Before

![Ventus in the courtyard with scrolling controls and the original maximum blend](images/2026-12-19-kingdom-hearts-plaza/before.png)

### After

![The same courtyard and controls with WebGPU maximum blending](images/2026-12-19-kingdom-hearts-plaza/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
