# Local NP profile queries

## Change

- Implemented the seven `sceNp` profile queries in the existing library. The calls write the online ID, NP ID and user records, account region, language list, content rating, and chat restriction with the reference ABI and output bounds.
- The offline profile uses the configured PSP nickname when it fits the NP ID format, the configured system language, and the configured parental lock. It reports the reference's virtual age and region values and has no avatar URL. These fields describe a local virtual profile. The change leaves the existing ticket parser and network sign-in behavior in place.

## Verification

- Both guest engines originally failed at the missing online ID import. The regression checks all seven exports, exact record extents, malformed pointers, invalid nickname handling, region bytes, Spanish locale, and parental settings.
- Build, 889 unit tests, and 12 local server tests passed. The pinned NP ticket parsing and ad hoc initialization fixtures passed on both the JIT and interpreter. Neither fixture exercises a remote NP session. The pinned HLE inventory fell from 529 to 522 unresolved candidates.
- After incorporating the concurrent VFPU change, the build, 891 unit tests, and 12 server tests passed. The matrix and VAVG fixtures passed on each guest engine alongside the NP ticket fixture. The JIT also passed ad hoc initialization.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
