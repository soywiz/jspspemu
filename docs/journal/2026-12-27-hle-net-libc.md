# Network library utility exports

## Change

- Ported 25 recovered `sceNet` utilities for byte order, guest buffers, strings, numeric conversion and formatted output. They reuse the current memory bus and shared libc formatting. The existing transport and networking lifecycle are outside this batch.
- Registered `sceNet_lib` with ten NIDs backed by the same native function objects as `sceNet`. A restricted module alias exposes only its selected NIDs and tracks initialization through the canonical module.

## Verification

- Four guest syscall tests failed before the change on missing exports. They pass afterward on both the JavaScript JIT and interpreter. They exercise the aliases and utilities, including va-list formatting, overlapping copies and byte-order round trips. The 728-test Node unit bundle and build passed.
- PSP autotests `net/inet/errors`, `net/inet/limits` and `net/adhoc/apctl` passed in both backends. They exercise the existing socket and ad hoc integration after adding the libraries.
- The pinned audit reports 898 unregistered candidates, down by 34. `sceNetStrtoul` in the user library is marked unimplemented by Jpcsp despite delegating to its integer parser. The local utility exercises the same shared parser as the verified `sceNet_lib` export.
- The partial alias NIDs are `2A73ADDC`, `4753D878`, `80C9F02A`, `94DCA9F0`, `9CFBC7E3`, `A0F16ABD`, `B5CE388A`, `BCBE14CF`, `D8722983`, and `E0A81C7C`.

## Remaining risks

The random utility uses host randomness across the signed 32-bit range, matching the behavior in Jpcsp. The exact PSP random sequence and malformed-format behavior are unverified.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
