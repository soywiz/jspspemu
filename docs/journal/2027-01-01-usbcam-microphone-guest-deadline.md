# Report USB camera microphone reads at the guest deadline

## Problem

The full local Wasm test run intermittently reported that a pending USB camera microphone read still returned zero bytes at its guest deadline. The module added the delay to an elapsed timestamp measured in floating-point microseconds. The timer computed its deadline in guest cycles. Starting at cycle 113,719 makes the two calculations differ by one representable microsecond fraction. Advancing exactly 40 ms then leaves the poll result equal to zero even though the scheduled deadline has arrived.

## Change

Compute the microphone deadline from the clock's guest cycles before converting to microseconds. Its completion timer and polling path use the same delay rounding. The saved deadline still uses the existing microsecond representation.

## Verification

- The test injects a guest clock at cycle 113,719 and checks that a silent 882-byte read still reports pending one microsecond before completion. It returned zero bytes at the deadline on `4838f34a`. With the fix it reports all 882 bytes at the deadline. The test also checks the busy response and the untouched byte following the read buffer.
- All 41 focused camera tests, 1,827 unit tests, 15 isolated server tests and the web build passed. PSP microphone input, audio length and thread scheduling fixtures passed in Wasm and the interpreter. Physical camera capture was outside this verification.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
