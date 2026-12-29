# Reuse the bounds of pending Wasm regions

## Problem

The CPU analyzes a region and reserves its interior entry points for the Wasm compiler worker. When the interpreter reaches an interior entry before the worker replies, it can analyze the same guest words again. The worker skips entries already reserved, but the CPU has already spent time decoding them and recording another region.

## Change

For an entry already reserved by the worker, the CPU reuses the known bounds of the pending region while interpreting live instruction words. A ready entry still runs in Wasm at dispatch. If the worker releases the reservation without installing the entry, a later visit can analyze it as a new region. The existing instruction cache invalidation continues to remove the owner's reservations and compiled code.

## Investigation

Three fresh headless Chrome profiles per CPU backend restored the same Juiced 2 slot 4 checkpoint from local storage at 4× with WebGPU and xBRZ. The second vblank interval was 397–408 ms with Wasm and 891–909 ms with JavaScript. Wasm ran 940,386–984,804 interpreted guest instructions and 520,406–565,188 native guest instructions in that interval, with zero JavaScript regions. No trace reproduced the earlier four-second stall. The longest GPU queue completions in these runs overlapped CPU work. Synchronous GE mailbox waits stayed below the 4 ms tracing threshold. The CPU watchdog recorded neither a multi-second scheduling gap nor a host-pending call of that length.

A separate prototype sent the interpreted cycle check through the existing compiled-cycle fast path. Two 90-vblank restores measured second intervals of 393–394 ms against 394–407 ms in two controls. The complete windows overlapped. This prototype stayed out of production.

## Verification

The new unit test first failed because requesting an already reserved interior entry ran analysis again. After the change it also verifies that a compiler reply without the entry clears the reservation and that a rewrite followed by instruction cache invalidation sends the new words to the compiler. All 154 focused Wasm unit tests passed.

The production web build, 1,316 unit tests and 12 serving tests passed. Four PSP fixtures passed on both Wasm and the interpreter. They cover branch delay slots, instruction cache invalidation, VFPU prefix branches and line rendering.

Two alternating comparisons of the final change used four fresh headless profiles. Counts and analysis timings cover the first three vblanks after loading the checkpoint. The full window covers 90 vblanks.

| Version | Regions analyzed | Time in region analysis | Second vblank interval | Full cold window |
| --- | ---: | ---: | ---: | ---: |
| Control | 5,427 | 34.1 ms | 396 ms | 2,268 ms |
| Change | 3,071 | 23.2 ms | 393 ms | 2,303 ms |
| Change | 3,076 | 23.7 ms | 400 ms | 2,366 ms |
| Control | 5,411 | 36.9 ms | 396 ms | 2,348 ms |

Each run presented 89 frames without JavaScript compilation, compiler failures, browser errors or dialogs. Warm repeats produced the same canvas fingerprint across the four runs. Their 90-vblank windows overlapped at 1,721–1,856 ms. Cold endpoints sometimes differed between runs. The accounting shows less time decoding regions on the emulator worker. The end-to-end cold intervals stayed in the same range, and the intermittent initial stall remains unresolved. Juiced 2 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
