# Profile the two Wasm execution paths in MediEvil

## Finding

The browser’s JavaScript dynarec setting allocates shared Wasm memory in fast mode. It uses the newer block compiler for supported instructions and links control-flow edges through a table. The other setting, labelled Wasm, uses the earlier compiler for short, integer-only, single-entry loops. The rest of the guest code runs through generated JavaScript. In the split-worker player that setting uses an ordinary shared buffer for PSP RAM. Loads and stores inside the older Wasm loops therefore call JavaScript for the guest bus.

## Verification

Used the same MediEvil Resurrection checkpoint and analog input for both modes in Chrome at 4×. Restored the checkpoint once to warm each compiler, restored it again to profile the first 120 guest vblanks, and sampled the CPU worker through the DevTools Protocol. Timings in the profile include the interval needed to collect the result. The vblank timer covers the replay itself.

| CPU setting | Replay time | Presents | Old Wasm loop entries | JS compile time |
| --- | ---: | ---: | ---: | ---: |
| JavaScript dynarec with shared Wasm blocks | 2.093 s | 120 | 0 | 20 ms |
| JavaScript dynarec with shared Wasm blocks disabled in the test bundle | 7.111 s | 121 | 0 | 53 ms |
| Wasm loop backend | 7.391 s | 121 | 184,952 | 67 ms |
| Wasm setting with the old loops disabled in the test bundle | 7.322 s | 121 | 0 | 65 ms |

The older loop runner accounted for about 249 ms of inclusive sampled time. Of those loop entries, two used the interpreter while a module was unavailable. The older setting spent about 973 ms in cycle accounting and 879 ms testing VFPU prefixes, alongside several seconds in generated JavaScript and dispatch. Samples in synchronous GE waits took 228 ms with the hybrid path and 282 ms with the loop path. The GPU wait and new block compilation explain only a small portion of the difference on this warm replay.

The two control bundles each changed one condition and ran without DevTools sampling. Disabling the shared block compiler reproduced the slowdown. Disabling the legacy loops had little effect on the measured replay, even with zero entries into their runner. The small timing difference between those two Wasm-setting runs mixes the effect of the change and profiling overhead.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
