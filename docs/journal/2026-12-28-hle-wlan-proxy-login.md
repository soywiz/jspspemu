# Preserve guest proxy login fields in WLAN profiles

## Problem

Utility rejected network profile fields 11 and 12 even though they are part of the PSP NetParam interface. Both pinned emulators supply dummy strings. PSPSDK declares a 128-byte string area in `netData`, and Jpcsp writes a terminated string. PPSSPP's 255-byte copy is marked as a guess. [PSPSDK NetParam header](https://pspdev.github.io/pspsdk/psputility__netparam_8h_source.html) · [Pinned PPSSPP NetParam implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1337)

## Change

The internal Utility setter accepts terminated proxy login fields into the draft. The public and internal getters return the stored bytes and terminator within the SDK string area. Profile copies own their byte arrays, and the existing IndexedDB store validates and retains them across reopen. Earlier profiles return an empty string. HTTP authentication negotiation and a physical capture of the exact field limit remain pending.

## Verification

- The new guest tests failed at the rejected NetParam selector before the change. They now pass in JavaScript JIT and interpreter. The tests cover non-UTF-8 bytes, a 127-byte value, an unterminated input, an empty cleared value, a null output and a sentinel after the terminator. They also verify that edits in the draft leave saved slots intact and that a copied slot survives deleting the original.
- All six guest persistence checks passed in headless Chrome with real IndexedDB. The build, 1,139 unit checks and 12 web server checks passed.
- The six full JIT integration shards passed 811 of 811 checks with Deno 2.9.9 and macOS WebGPU. The results were 244/244, 114/114, 114/114, 113/113, 113/113 and 113/113. The captured `net/inet/offline`, `net/http/ids` and paired infrastructure LAN cases passed in JavaScript JIT, interpreter and Wasm.
- The pinned inventory remains at 406 review entries, with 372 unregistered reference pairs, 10 local placeholders and 24 partial local implementations. The verified proxy fields narrow the existing `sceUtilityGetNetParam` entry.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
