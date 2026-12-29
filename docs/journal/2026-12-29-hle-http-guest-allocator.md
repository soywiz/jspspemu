# Use PSP HTTP guest allocator callbacks for response headers

## Problem

Games could obtain an HTTP response header pointer but could not provide the allocator used to make it. PSPSDK declares `sceHttpSetMallocFunction` with malloc, free, and realloc callbacks. Both pinned emulators leave the callback registration inert. [PSPSDK](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [Firmware exports](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceHttp.cpp#L629-L632) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceHttp.java#L1224-L1228)

## Change

Register `sceHttp/0xF49934F6` and call its guest allocator while receiving and growing a response header. The completed header, including the NUL terminator, stays in the successful allocation and is returned by `sceHttpGetAllHeader`. A cache hit uses the same allocator. The allocation retains its own free callback and global pointer across allocator changes and save states. Failure or cancellation releases the allocation still owned by the operation. Request deletion and HTTP shutdown release completed headers through their owning callbacks.

HTTP objects, TLS state and other internal emulator data remain host-managed. Firmware allocation order, callback registration timing and error codes on physical PSP hardware remain unverified.

## Verification

- The regression failed before implementation on the missing export in every CPU backend. JavaScript dynarec, interpreter, and Wasm now verify the callback arguments and PIC target, fragment growth into a new buffer, preservation across a save, cleanup after allocator exhaustion, abort during realloc, a cached response, and deletion and shutdown.
- A guest ELF running a TCP peer passed through the normal Node headless loader with each backend. It verifies the old header pointer and the bytes visible to realloc, the new pointer returned by `sceHttpGetAllHeader`, and the block passed to free on rejection and on success.
- The build, 1,325 unit cases, and 12 serving checks passed. Six captured PSP HTTP and socket fixtures passed per backend. The captured fixtures cover the surrounding HTTP and TCP paths. The synthetic tests call the allocator import directly.
- The pinned audit reports 432 pending pairs, of which 326 are unregistered, 103 have partial local behavior, and three are local placeholders. The new implementation remains partial pending hardware coverage of the firmware allocator contract.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
