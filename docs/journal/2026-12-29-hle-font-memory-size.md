# Report system font memory requirements

## Problem

The `sceFontCalcMemorySize` NID `0x2F67356A` had unimplemented registrations in `sceLibFont` and `sceLibFttt`. Both reference handlers leave the query unimplemented. The PSPSDK describes a font library handle, a style, an error output, and a byte count. [PSPSDK Fonts Library](https://pspdev.github.io/pspsdk/group__LibFont.html)

## Change

The query validates the live library and style, uses the existing exact style lookup, and returns the memory budget of the selected system font for the default `sceFontOpen` mode. It leaves the guest allocator and font slots untouched. The existing `sceLibFttt` and `sceFont` aliases use the same implementation and library handles. The captured `font/open` fixture supplies allocation measurements for the default open. A physical measurement of the query itself remains necessary to confirm whether firmware reports the same budget and how it treats matching and errors.

The pinned inventory has 458 pending entries, with 322 explicitly unimplemented and 136 partial. Every pending entry is registered by library and NID.

## Verification

- The new regression first failed with `0x8002013A` on all three CPU backends. It now matches the two library queries to actual guest allocation callbacks for Japanese and two Latin faces. It also checks invalid inputs and released handles. The full suite exposed obsolete census assertions expecting the `sceLibFttt` alias to stay unimplemented and `sceFont` to lack the export. The census now verifies both aliases alongside the unresolved declarations.
- After rebasing onto the Wasm change in `c94689dd`, the production build, 1,382 unit cases, and 12 serving checks passed. The captured PSP cases `font/open`, `font/fontinfobyindex`, `font/find`, and `font/optimum` passed on dynarec, interpreter, and Wasm. Four VFPU conversion and prefix cases also passed on Wasm.
- A MIPS ELF opened in the normal headless loader imports both library names and compares their Japanese font size with the guest allocator's actual byte count. It passed on all three backends.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
