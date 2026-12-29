# Cancel obsolete Wasm resume compilation in the worker

## Investigation

In Juiced 2 slot 4, the saved profile contained 3,180 regions in 142 batches. Two fresh Chrome launches with the profile had a 235–236 ms second vblank interval. Two launches with profile compilation disabled had a 319–320 ms interval. With the profile, the interpreter executed 479,222–498,655 instructions in that interval, compared with 888,022–899,479 without it. All launches presented 89 frames in 90 vblanks and generated zero JavaScript dynarec regions.

Increasing resume requests to 48 regions reduced that interval in one alternating comparison, but total time from load request to vblank 90 overlapped. Grouping only adjacent full batches also overlapped in Juiced 2, Driver 76 and MediEvil. Keeping only 4, 12 or 32 optional requests in flight did not improve Juiced 2. A limit of four left roughly twice as much interpreted work in the second vblank interval as the control. These trials left the profile's batch size and submission policy in place.

The emulator already aborts the old profile on another restore, a save overwrite or game shutdown. The CPU worker discarded completed results from an aborted profile, while the separate compiler could still start obsolete queued requests.

## Change

Give each resume operation a shared cancellation flag that is set by its existing abort signal. The compiler checks it before decoding or emitting a request and again before returning the modules. Result publication still validates the restored guest words. Ordinary demand requests use the same compiler worker and their existing error handling.

## Verification

- The new regression failed because two optional requests lacked a shared cancellation flag. It now checks that aborting the profile sets the flag for both, and that an ordinary demand request stays independent. All 150 focused Wasm unit tests passed.
- The production build passed. In Chromium, the actual compiler worker discarded 32 queued cancelled requests and then returned a valid WebAssembly module for a demand request. The test placed invalid region records in the cancelled requests so entering their normal decode path would have produced an error.
- All 1,297 unit tests and 12 serving tests passed. Six PSP hardware fixtures passed with both Wasm and the interpreter, including exception return, arithmetic, branches and delay slots, VFPU prefixes, and thread startup.
- This change addresses cancellation of obsolete work. The measured normal cold interval in Juiced 2 remains open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
