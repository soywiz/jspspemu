# Deliver Syscon battery and AC supply callbacks

## Changes

- Registered the low-battery callback and both AC supply slots in `sceSyscon_driver`. The firmware catalog and uOFW export table identify 28 imports for these operations. The two AC slots are independent registrations for the same supply event.
- The main-thread player and CPU worker send battery samples through the same emulator method. Changes in the emulated battery's low state or AC state queue guest GPIO interrupts, preserving each callback's registered GP and argument. AC uses the browser charging flag, consistent with the existing PSP power query. Battery samples that stay within the same state do not queue another interrupt.

## Verification

- Both guest modes initially failed at the missing low-battery registration import. The fixture now covers every alias, invalid callback pointers, both threshold transitions, independent AC callbacks, registration removal, and the callback registers. Existing Syscon WLAN callbacks also passed the unit suite.
- The build, 948 unit tests, and 12 local server tests passed. `power/power`, `power/cpu`, and `umd/callbacks/umd` passed on the JIT and interpreter. The guest regression injects samples through the shared emulator entry point. Physical AC sensing and model-specific Syscon polling frequency remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
