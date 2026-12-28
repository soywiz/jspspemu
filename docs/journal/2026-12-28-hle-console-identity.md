# Retail console identity driver exports

## Change

- Implemented the PS code, PS flags, and series queries in `sceChkreg_driver`. The two existing virtual motherboard models supply their own series and product subcode. The virtual retail product uses the same Europe, Middle East and Africa code as PPSSPP. A retail PS-flags request returns the firmware's documented error and leaves the output untouched.
- Added `sceOpenPSIDGetPSID` under the firmware's `sceOpenPSID_driver` library, using the existing stable virtual console ID. The shared OpenPSID NID is re-exported from the user library.

## Verification

- Both guest engines originally failed at the missing model query. They now pass checks for both PSP motherboard models, all eight PS code bytes, output bounds, invalid flags indices, and matching public and driver console IDs.
- Build, 871 Node tests, and 12 local server tests passed. Four PSP sysmem and UMD fixtures passed on the JIT and two passed on the interpreter. The identity tests use the emulator's modeled retail units. The pinned audit reports 615 unresolved candidates.
- Region checks remain unresolved because PPSSPP accepts every region and JSPspEmu has no firmware region-table state. The audit's user-library PSID row remains a library naming difference because the firmware places the export in the driver library.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
