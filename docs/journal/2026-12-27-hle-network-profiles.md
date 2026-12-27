# Saved WLAN profile utility imports

## Change

- The three public utility calls check configured PSP wireless profiles, read their fields and return the latest profile ID. Profile zero selects that ID, which initially points to slot one.
- The getter and latest-ID setter also resolve through their two NIDs each in `sceUtility_netparam_internal`. The [firmware export table](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility_netparam_internal.html) places the Jpcsp annotations `67C2105B` and `6D77B975` in that library. The audit still lists those two candidates under Jpcsp's Java class name.
- Profile name and SSID use the configured SSID. Security comes from the matching access point, with the PSP utility representation for WPA. The existing profile model uses automatic addressing. Requests for unavailable fields, including keys and static addressing, report a bad parameter. The pinned references use synthetic profile data, so hardware behavior for empty and unconfigured fields still needs comparison.

## Verification

- The two MIPS import regressions failed on the missing public NID before the change. They pass on the JavaScript JIT and interpreter and exercise the real configured profiles, buffer widths, alias binding and error paths.
- Build, 794 Node unit tests, 12 server tests and four paired PSP fixtures passed. The sandboxed server check could not bind a loopback port and passed when rerun with loopback access.
- The pinned audit reports 744 unresolved candidates. Its source inventory includes the three public calls and omits the four NIDs under the internal library name.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
