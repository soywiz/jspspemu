# PSP floating-point helper imports

## Change

- Implemented the three `sceFpu` imports from Jpcsp's `libfpu` module. Rounding accepts the guest floating-point argument register and matches Jpcsp's signed integer conversion for ties, overflow, and NaN.
- The control calls read and update the calling CPU's rounding mode, condition bit, and flush-to-zero bit. They use the existing FCR31 state and preserve the exception fields.

## Verification

- Both guest engines originally failed at the missing rounding import. Tests now call all three NIDs, vary the floating-point argument independently of integer registers, and verify caller state and previous control values.
- Build, 898 unit tests, and 12 local server tests passed. Four PSP FPU fixtures passed on each guest engine. These fixtures verify the underlying FPU behavior. The exact library imports were checked through the MIPS regression. The pinned inventory fell from 507 to 504 unresolved candidates.
- After incorporating the concurrent Wasm VFPU change, the build, 900 unit tests, and 12 server tests passed. The two FPU and two VFPU branch fixtures passed on the JIT and interpreter. Both VFPU branch fixtures also passed on Wasm.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
