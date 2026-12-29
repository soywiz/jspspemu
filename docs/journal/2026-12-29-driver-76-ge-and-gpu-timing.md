# Driver 76 GE and GPU timing after checkpoint restore

## Problem

Driver 76 averages close to full speed at 4× and still slows during a section of the saved drive. A replay of 600 guest vblanks after a lead-in produced 599 presentations in 10.08 s. Its slowest 120-vblank window took 2.23 s. Turbo took 10.10 s overall and 2.30 s in the slowest window.

## Investigation

Replayed slot 4 of the European release from revision `61d5344b` in muted, headless Chrome with the Apple WebGPU adapter. Each repeat restored the same state and played scripted acceleration and steering. The timing window excluded the first 60 vblanks. Tests used xBRZ and the Wasm CPU backend.

Separate CPU profiles located 973 ms in the CPU worker's GE mailbox waits and 180 ms in the Wasm dispatch function during an instrumented 2.43 s window. Processing pending work inside the GE status poll totaled 15.37 ms across 70,146 status queries over a separate 540-vblank replay. The PPSSPP and Jpcsp list-sync implementations also distinguish reporting a list's status from waiting for it.

An instrumented build added asynchronous WebGPU timestamps around the main GE render passes. Both scales used the same route and produced 479 presentations in the measured window. The GPU counters span the 60-vblank lead-in and the 480 measured vblanks. Wall times exclude the lead-in. GPU timings cover the sampled render passes and can overlap with emulation work. Copies and presentation are outside the measured passes.

| Warm replay | Timed passes | GPU render-pass time | Wall time, 480 vblanks | Slowest 120 vblanks |
| --- | ---: | ---: | ---: | ---: |
| 4× | 1,144 | 7,399.8 ms | 8,081.9 ms | 2,266.8 ms |
| 1× | 1,162 | 3,420.9 ms | 7,613.6 ms | 2,015.6 ms |

Render-pass count stayed similar while GPU pass time changed by 3.98 s. The reversibility of the scale setting and the smaller wall-time change make resolution-dependent fragment and render-target work the next targets for measurement. Driver 76 remains in the slow category.

## Prototypes

- The GE observed 1.17 million CLUT loads over 540 resumed vblanks. Keeping larger palette snapshots through partial loads, comparing words through the memory bus, and reusing texture source views produced timings within the spread of warm controls. The palette prototypes preserved prior snapshots and matched the reference over 2,400 synthetic loads with partial updates, writebacks and cache-mode changes.
- Waiting on the shared list status and asking the GE to yield at a draw boundary preserved progress. In the last comparison, the yield took 8,079 ms, including a slow window of 2,269 ms. Its control took 8,011 ms, including a slow window of 2,247 ms. The already-completed list shortcut also stayed within the control spread.
- Pooling GE call frames per display list did not improve replay time. It increased a synthetic nested-call benchmark from 72–78 ms to 94–97 ms.
- Replacing null table entries with a Wasm sentinel improved a synthetic linked-call loop from 4.55–4.60 ms to 3.61–3.75 ms. It increased cache initialization from about 8 ms to 34–35 ms, and the game replay overlapped the control. A null-aware typed-table prototype took 5.31–5.34 ms in the synthetic loop.

## Verification

The scale trials completed without shader or GPU timestamp errors, game dialogs, Wasm failures or JavaScript CPU regions. The presentations and vblank windows were counted separately. No production changes were made in this step.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
