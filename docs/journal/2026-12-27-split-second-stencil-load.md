# Defer host stencil loads until a draw needs them

## Problem

The Airport Terminal race reads the alpha restored for several small color buffers only when packing native framebuffer words. A full-size WebGPU stencil texture transfer ran before those draws anyway. A previous 4× trace found 89 such intervals among 161 restores.

## Change

After a complete color restore, keep the restored alpha in the color texture and the backing stencil buffer. The native pack shader can consume the color alpha while the host stencil load is deferred. Stencil tests, stencil writes, alpha writes and destination-alpha feedback materialize the host stencil before their draw. Depth switches and partial stencil patches also materialize it before reading the attachment. The mapped readback path keeps its original source.

## Verification

- The new WebGPU regression restores two RGBA4444 pixels with different alphas. Packing produces the correct words while the host stencil still contains the previous values. The test then opens a color-only pass and issues a stencil comparison, which loads the expected stencil bytes before the second draw. The previous revision fails because the attachment already contains the new values before the stencil draw.
- Two 4× Chrome traces from the Airport Terminal driving checkpoint contained 321 stencil copies in nine repeated effect sequences before the change and 138 copies in six afterwards. That is about 36 and 23 copies per sequence. Another application shared the GPU during these captures, so the comparison uses copy counts per effect sequence. Split/Second remains in the slow category.
- All 33 WebGPU restore tests, 76 combined WebGPU edge and depth tests, and both PSP integration cases (`gpu/commands/blend565` and `gpu/stencil/writemask`) passed.
- All 688 unit tests and 12 server tests passed after stabilizing the [microphone clock fixture](2026-12-27-microphone-test-clock.md).
- The previous investigation confirmed that WebGPU requires full depth/stencil subresource copies. Deferring the load preserves the full copy when the attachment is needed.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
