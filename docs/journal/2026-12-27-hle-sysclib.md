# Kernel and user Sysclib exports

## Change

- Ported 24 `SysclibForKernel` NIDs and seven `SysclibForUser` NIDs. Kernel calls implement bounded guest memory and string operations, numeric parsing, formatted output and 64-bit unsigned quotient and remainder. User calls cover case-insensitive comparison and allocation from the current user partition. The two `oe_free` NIDs release the same allocation records.
- Reused the current allocator, memory bus and native call dispatcher. Added 64-bit unsigned division to the existing `Integer64` representation for arithmetic and formatting without loss of precision.

## Verification

- Six new guest tests failed on missing imports before the change and passed afterward on the JavaScript JIT and interpreter. They exercise all 31 NIDs, including overlapping copies, bounded and NUL-padded strings, truncating `snprintf`, 64-bit register pairs, and reusing a freed user allocation. The Node unit bundle passed 714 of 714 tests.
- The adjacent PSP `misc/libc` fixture passed before the port and passed on both backends afterward. It exercises libc time and the existing `scePaf` imports. The new tests exercise the `Sysclib` imports directly.
- Build and `git diff --check` passed. The pinned references report 973 unregistered candidates. Export names and NIDs can be checked with `hle:compare` and `--module=SysclibForKernel` or `--module=SysclibForUser`.

## Remaining risks

The formatter covers the recovered integer, string and floating-point specifiers. Hardware output for unusual conversion specifiers, malformed guest strings and all locale-dependent cases is unverified. Kernel memory copies use the emulator's memory bus and have no hardware MMIO fixture.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
