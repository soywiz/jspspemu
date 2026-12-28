# Read PSP ID Storage device records

## Changes

- Implemented leaf size, whole-leaf read, and bounded lookup in `sceIdStorage_driver`. Supported records contain the USB vendor and product descriptors, the current emulated WLAN MAC address, and the WLAN device revision selected by the PSP model. Other keys return the firmware missing-key error. The implementation uses the same MAC as `sceWlanDrv`.
- The inventory records Jpcsp's Java class name separately from the firmware library. PPSSPP registers lookup under the driver and models the MAC leaf. The USB and radio revision layouts follow Jpcsp. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/idstorage.prx_sceIdStorage_driver.html) [Firmware lookup source](https://github.com/uofw/uofw/blob/master/src/kd/idstorage/idstorage.c)

## Verification

- Both guest import tests initially failed at the missing leaf size NID. They now read the supported records on the two emulated PSP models and check signed return codes, key truncation, partial copies, bounds, and preservation of destination bytes on failure.
- The build, 922 unit tests, and 12 local server tests passed. `net/adhoc/apctlinit`, `net/adhoc/adhocctl`, `sysmem/kernel/partitions`, and `misc/reg` passed on the JIT and interpreter. Those captures exercise neighboring code. A pinned PSP capture directly calling these driver imports was unavailable.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
