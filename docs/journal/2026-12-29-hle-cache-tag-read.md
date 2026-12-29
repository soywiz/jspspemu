# Read Allegrex cache tags through the PSP utility libraries

## Problem

The legacy D-cache and I-cache ReadTag imports and their L1 aliases did not resolve. The existing probes also treated cached virtual aliases as the same address, and the D-cache probe could only report a hit or miss. The firmware reads the two ways by set index, returns their tag words in v0 and v1, and clears each kernel-address tag for the user import. The D-cache probe distinguishes a clean hit from a dirty hit. [uOFW D-cache diagnostics](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/start.S#L962) · [uOFW I-cache diagnostics](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/start.S#L1284) · [Firmware exports](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/exports.exp#L244)

## Change

Both utility libraries resolve the four ReadTag NIDs and return the modeled address, valid and dirty bits through the guest ABI. I-cache observation records the actual guest address. Observed code enters the interpreter for aliased PCs so those fetches retain their segment, and uncached aliases leave the I-cache tags untouched. Large I-cache range invalidations visit only matching tags. D-cache fills retain the segment of the guest address and writeback clears the dirty bit while preserving the address.

The D-cache model still shares cached aliases of main RAM. Exact invalid tag words, lock and parity fields, the secondary diagnostic read, L2 behavior, cache payload and timing fidelity, and direct measurements of the ReadTag ABI on a physical PSP remain open. The eight exports are recorded as partial. The PPSSPP `29f0a23` and Jpcsp `00ac4d6` audit now lists 474 pending pairs across 101 libraries, with 296 explicit unimplemented registrations, 178 partial exports, and zero unregistered candidates. The eight added audit rows come from the firmware-confirmed exports.

## Verification

- The earlier revision fails the guest test on the unresolved `UtilsForUser/0xFB05FAD0` import in all three engines. The updated fixture checks both return registers and both libraries, same-index reads, user filtering, cached and uncached alias execution, and a guest store followed by writeback. All 39 targeted tests pass. A standalone Allegrex ELF with actual PSP imports verifies the tag ABI and probes through the regular Node CLI in dynarec, interpreter, and Wasm.
- The kernel I-cache range wrapper in this checkout has a void ABI. A test initially assumed a zero return and was corrected to observe the evicted line. The first build also caught direct data-cache test callers that supply only the physical address. The fill method defaults the guest address to the physical address for those callers.
- Representative JavaScript and Wasm loop compilation without I-cache observation emitted byte-identical code at the baseline and with the change.
- The web build passed. Both project test commands passed all 1,421 unit tests and 14 serving checks. The captured `cpu/icache/icache`, `cpu/lsu/cacheop`, `misc/dcache`, and `dmac/dmactest` cases passed in dynarec, interpreter, and Wasm.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
