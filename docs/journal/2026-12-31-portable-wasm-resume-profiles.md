# Carry Wasm resume regions with portable save states

## Investigation

Replayed the Silent Hill Shattered Memories (ULES01352) snowy-street checkpoint in fresh headless WebKit contexts. Wasm's first maximum interval was 112 ms at 4× and 114 ms at 1×. The JavaScript dynarec measured 564 and 569 ms in the same comparison. On warm repeats, both engines had similar throughput at each scale. With extra instrumentation, Wasm interpreted 688,587–810,957 guest instructions before the first vblank. Roughly 50 compiler requests completed in that interval, before the first observed GE submission. The instrumented timing includes probe overhead.

A separate trial imported the learned resume profile into an otherwise fresh browser's local profile store. It held 131 batches, 3,054 regions and 109,456 guest words. The first vblank came after 49–51 ms, compared with 103–111 ms without the profile. A traced seeded run interpreted 8,912 instructions before the first vblank. The second interval was still about 115 ms. Before this change, transferring only the save-state file left the learned profile behind in IndexedDB.

## Change

Record the recent Wasm regions as an optional bounded binary buffer when saving a PSP state. Keep complete compilation batches so the existing artifact cache can recognize them. The file keeps the same version and encodes the profile as a regular buffer node. Its optional metadata advertises the buffer to new readers. Load startup can submit that profile while the state is being prepared when a local profile has not already started. Wasm publication still validates the recorded instruction words against restored guest RAM. Malformed profile data is discarded independently of the guest snapshot. Temporary state used when switching CPU engines keeps its existing path.

## Verification

The regression reads the portable hint before applying the guest state, checks the code and entries, then corrupts the optional buffer and verifies that the guest state still restores. All 1,779 unit cases, the 14 local server tests and the web build passed. The profile-offer assertion failed on the previous build. An initial PSP command selected three invalid fixture paths. With the actual paths, instruction-cache, VFPU-prefix, branch-delay and vblank-wakeup fixtures passed on both Wasm and the interpreter.

## Browser comparisons

Reopened the same PSP state in fresh headless browsers. The control file differed only by the optional metadata field that advertises the profile. Both files retained the buffer and the same guest state. Tests used 4× WebGPU with xBRZ, the Wasm compiler worker, separate CPU and GE workers and disabled presentation filters. Every Wasm run presented 117 images in 120 guest vblanks.

| State and browser | Longest control interval | Longest interval with hint | Request through vblank 60, control / hint |
| --- | ---: | ---: | ---: |
| Original snow checkpoint, WebKit | 113 ms | 114–116 ms | 1,407–1,412 / 1,379–1,384 ms |
| Original snow checkpoint, Chromium | 137 ms | 137 ms | 1,320 / 1,282 ms |
| Checkpoint written by the updated app, WebKit | 206–207 ms | 129–135 ms | 1,436–1,442 / 1,373–1,377 ms |

On the original checkpoint, the WebKit interval from resuming the guest to the first vblank fell from 99–103 to 50–51 ms. The production trace counted 10,193 interpreted instructions in that interval with the embedded profile, compared with about 811,000 in the earlier unseeded 4× trace. The second interval still included GE draw preparation and more CPU compilation. The save written by the updated app contained 44 batches, 1,045 regions and 190,956 profile bytes in a 29.3 MB state. The previous `e48a084c` build restored that same file and rendered all 117 images. A separate interpreter run restored the file with the learned hint and rendered 27 images in 30 guest vblanks.

The matched Chromium captures agreed pixel for pixel. Differences between some WebKit captures also occurred between repeated controls on the same input. The WebKit capture comparison is limited by timing differences between replays. All Wasm replays had zero JavaScript dynarec compilations and zero Wasm failures. This change reduces restoration latency. Sustained 60 FPS and installed Safari remain open.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
