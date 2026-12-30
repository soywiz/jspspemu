# Enumerate USB drivers through the PSP driver-list exports

## Problem

`sceUsbGetDrvList` was registered as an unimplemented import. A guest could register a USB driver and start or stop it, but could not list the bus registrations.

## Change

Implement the user and kernel exports with the firmware's 48-byte records. The two flag bits select started or stopped drivers. Started drivers come first, and stopping a registered driver places it at the end of the stopped list. The return value counts matches beyond the capacity of the output buffer. Validate every record size before writing and preserve the untouched fields in populated and empty records. Save the stopped-driver order and derive an initial order from existing registrations when loading older states.

PPSSPP has a null handler for the user export and Jpcsp returns success without filling any records. The contract was derived by executing the USB PRXs bundled with the local releases of Ridge Racer and TalkMan. [PPSSPP USB exports](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsb.cpp#L235) · [Jpcsp driver-list entry](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUsb.java#L187)

## Verification

- The new guest regression fails on the unresolved import before the fix. On interpreter, JavaScript JIT and Wasm it now checks invalid pointers, flags and record sizes, interrupt context, count-only and truncated queries, untouched bytes, state transitions, and ordering after restoring a persistent save slot.
- Booted the two local retail releases and ran their original peripheral module entry points. Ridge Racer registered `USBPSPCommunicationDriver` and TalkMan registered `USBMicDriver`. With each peripheral still registered, 16 queries matched byte for byte against the original USB library on all three engines. Test drivers with minimal valid USB descriptors exercised the started and stopped lists. The initial start probe used null device descriptors and failed validation, so it only established the stopped-list behavior.
- After rebasing onto the RGB565 texture change, the web build, 1,697 unit tests and 14 server tests passed. Four PSP autotest cases passed on each engine, covering module loading, interrupt callbacks and semaphore polling and waits. Both retail comparisons also passed again. The pinned test suite has no driver-list capture.
- The pinned inventory reports 560 pending pairs and zero unregistered pairs. The list covers registered guest drivers and running virtual drivers. Physical transfers and registrations performed only by firmware modules that are absent from the guest remain outside this check.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
