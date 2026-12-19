# Restore framebuffer rows using the first draw bounds

## Problem

Two synchronous color downloads remained after the strip optimization. A scissor covering 253 native rows made a restore look too large to perform on the GPU. The first sprite sampled just 33 rows of the reinterpreted target.

## Change

When the first draw or feedback copy needs color and the encoder has no open render pass, retry the resident snapshot restore for the exact draw interval. Keep queue uploads for uncovered data, active render passes and later row extensions.

## Verification

- The wide-scissor regression recorded zero GPU copies before the fix. It now checks 33 row copies, the final byte offsets, and reuse without another restore.
- Build, 256 emulator tests, one isolated-server test and five PSP graphics cases passed (lines, blend565, blocktransfer, copy and depal).
- A 2× browser replay of the Attica encounter recorded 105 new presentations in eight seconds, with strictly increasing surface generations and no fallback to RAM. Reviewed the attack sequence, eight-hit counter and tutorial overlay in the capture.
- The instrumented replay retained one synchronous download per frame for a texture gap spanning different pixel formats. The game thread still occupied roughly 930 ms per second during the sampled interval. Frame order alone cannot detect every possible graphical defect.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
