# Measure delayed Wasm emission on the MediEvil replay

## Investigation

The independent Wasm dispatcher still took over 200 ms to produce the first frame after restoring the Dan’s Crypt snapshot. A test worker retained each decoded region and deferred its Wasm byte emission until the PC was seen again. The worker checked the cached region identity before submitting it so invalidated guest code could not be installed.

## Results

- Two alternating Chrome pairs at 4× used the same 455-vblank input sequence. Immediate emission took 222–226 ms for the first vblank and 43–45 ms for the third. Waiting for a second visit took 183–188 ms for the first and 83–91 ms for the third.
- The first 60 vblanks took 1.501–1.532 s with immediate emission and 1.529–1.590 s with a second visit. Of the 8,477–8,633 regions seen over each trial, 7,344–7,437 reached emission. Most regions still needed compilation.
- The policy spread the first long stall across more frames without improving the whole startup segment. It was tested only in an instrumented worker. The implementation continues to submit each region on its first encounter.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
