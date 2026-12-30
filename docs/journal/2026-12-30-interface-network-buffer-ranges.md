# Write and make packet ranges contiguous in PSP network buffers

## Problem

The interface libraries could read a range from a network packet. They lacked the exports for writing across a chain and making a range contiguous without moving it to the front of the packet.

## Change

`sceNetMCopyback` writes across existing fragments and extends the chain when required. It clears holes before the write, preserves existing shared storage, and updates the packet length to the farthest byte reached. A pool shortage leaves the successfully written prefix in place.

`sceNetMPulldown` returns the fragment and offset for a contiguous middle range. It can reuse room in the current or next fragment, split a suffix, or insert a new buffer. It uses a network cluster for a large replacement range and releases the input chain if the request cannot be met. Both operations resolve through the library and driver exports.

## Investigation notes

One original-driver comparison differed when a range started inside a fragment, reached its end, and supplied no output offset pointer. The original creates a replacement of the packet head's type in this case. A request ending earlier in the fragment uses the existing fragment's type when copying its suffix. The guest regression checks both cases.

## Verification

- The guest regressions failed on both missing NIDs on JIT, interpreter and Wasm before the change. They now cover writes across fragments, hole clearing, partial growth under pool exhaustion, range offsets, moving data into a successor, inserted fragments and chain release on failure.
- The original Ridge Racer `ifhandle.prx` and HLE agreed on 128 deterministic copyback inputs and 128 pulldown inputs on each backend. Separate cases covered shared external writes, a large cluster, exact-fit ranges and pool exhaustion after the pulldown header allocation.
- Ridge Racer's original `pspnet.prx` queue drain accepted the edited output and returned all 3,648 live bytes to the pool on all three engines. A complete multiplayer session remains unverified.
- The production build, 1,640 unit tests and 14 local server tests passed. Eight PSP cases covering variable pools, semaphores, callbacks, offline Inet and Ad Hoc passed on each CPU backend.
- The pinned reference audit lists 578 pending library/NID pairs and zero unregistered. The two new partial rows are for pulldown in both libraries. Hardware interrupt release callbacks remain unsupported.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
