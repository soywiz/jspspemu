# Implement the firmware audio clock output controls

## Changes

- Implemented the `sceSysreg_driver` clock output enable and disable operations. They set or clear bit 24 at `0xBC100058`, preserving the other device clocks. The PSP firmware catalog identifies twenty imports across the two operations.
- Registered `sceCodec_driver/376399B6` and the two earlier variants listed by pinned PPSSPP. They call the same clock control, as the uOFW codec does. Jpcsp uses `D507A82D` for clock disable, while the firmware catalog lists that NID under a separate unnamed family. `B6296512` is the identified 6.60 clock disable NID.

## Verification

- The guest test initially failed on the missing clock enable import on both engines. It now covers all 23 imports, both transitions, and preservation of the other bits at the hardware address.
- The build, 941 unit tests, and 12 local server tests passed. `me/audiofifo/audiofifo`, `audio/sceaudio/routing`, and `audio/audiocodec/basic` passed on the JIT and interpreter. Those captures exercise neighboring audio hardware and codec paths. The guest regression checks the clock bit directly. External clock signal timing on a physical PSP remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
