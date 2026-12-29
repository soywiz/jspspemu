# Warm Wasm blocks when restoring Driver 76

## Investigation

Driver 76 slot 4 had a cold interval of 308–309 ms between its first two resumed vblanks at 4× with WebGPU, xBRZ textures, and fast-forward. During that interval the CPU interpreted 668,000–674,000 instructions and analyzed about 7,800 regions. Region analysis took 42–43 ms, and synchronous GE commands accounted for about 0.2 ms. Loading the save, restoring memory and graphics, and restarting the timers took a separate 179–183 ms.

A probe cleared the code cache and resubmitted the regions observed on an earlier run while the same worker restored the save. The second interval fell from 257–264 ms to 38–39 ms. That probe reused the native compiler and browser process. Fresh worker launches were required to measure the persistent version.

## Change

The emulator records demand compilation from the first three vblanks after restoring a persistent save. The local IndexedDB cache holds the guest addresses and instruction words for up to eight game and slot pairs. It starts compilation on the Wasm worker while the save loads and checks every contributing instruction against restored PSP RAM before installing a module. Modules can also arrive after the game resumes. Writes to a save slot clear its local profile, and the normal demand compiler remains available if a profile is unavailable or stale.

An early implementation replaced a useful profile with the few misses recorded on a cache hit. The final implementation keeps the profile with greater instruction coverage and skips captures of fewer than 64 regions. The cache uses its own database and does not change the save file or its Dropbox representation.

## Verification

Replayed slot 4 in fresh CPU, GE, and compiler workers with and without reading the local profile. Each 90-vblank window presented 88 frames and generated zero JavaScript regions.

| Chrome replay | Longest of the first 12 resumed intervals | Resume to vblank 12 | Load request to vblank 90 |
| --- | ---: | ---: | ---: |
| Profile reads disabled, two runs | 299–303 ms | 720–734 ms | 2.424–2.587 s |
| Local profile, three runs | 194–233 ms | 557–599 ms | 2.337–2.428 s |

Five additional comparisons tested batches of 96 against the existing batches of 24. Larger batches cut the longest interval to 125–166 ms but extended the first interval to 67–91 ms, compared with about 12 ms for batches of 24. The 90-vblank windows overlapped. A separate 60 ms hold before resuming shifted time out of the measured frame intervals without a clear end-to-end gain. The player keeps batches of 24 and resumes as soon as the save is ready.

`npm run build` passed. All 1,245 unit tests and 12 serving tests passed. Seven selected PSP cases passed in both Wasm and the interpreter, covering VFPU prefixes and vectors, thread scheduling, GE bounding boxes, and game saves. The regular Chrome build restored slot 4 through Quick Load in two fresh launches, found the persisted profile, and ran the bundled `cube.cso` demo. The browser reported no page errors.

The first restore still needs to learn the profile. A save replaced on another device can retain an outdated local profile for the same slot. Instruction validation protects execution, but its compilation can contribute unnecessary work. Driver 76 remains in the slow category. Its sustained GE and rendering costs are separate from the restore stall.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
