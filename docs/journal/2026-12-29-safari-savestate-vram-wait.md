# Await the GE video-memory flush when saving a state

## Problem

While saving the Chains of Olympus menu in Safari, the GE idle-state request returned and the CPU worker timed out on the synchronous `flushVram` command. The message reported that the GE worker had failed to answer. A prototype that reused the guest wait queue completed save and reload in headless WebKit. An installed Safari run remained busy and later reported that WebGPU could not create a command encoder.

## Change

Send the VRAM flush through the existing asynchronous host request path. The GE worker applies pending CPU writes, writes back resident pixels and publishes the updated pending-page flags before replying. The CPU worker keeps guest dispatch paused and awaits that reply before reading the save data or resetting the renderer. The host request has a five-second timeout so an unresponsive worker cannot hold the operation open indefinitely while the flush is pending.

## Verification

- The new regression detected the old blocking command. It now delays the worker reply, checks that the operation remains pending and confirms that the pixels are readable once the reply arrives. Existing VRAM tests cover packed writes, untouched gaps and resident pixel replacement.
- The build, 1,456 unit tests, 14 local server tests and four Wasm GE integration fixtures passed.
- In headless WebKit at 4× with Wasm, slot 3 saved through the normal persistent save path in 231 ms, survived a page navigation and reloaded in about 80 ms. The replay advanced 120 guest vblanks. The separate installed Safari command-encoder failure remains open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
