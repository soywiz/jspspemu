# Map translated depth on demand in Chrome

## Investigation

At 4× on the Vineta K starting grid, visibility checks read the same depth word and then another word dozens of rows away in the same 512×272 snapshot. In the 360-VBlank trace, 184 pairs hit this pattern after startup. The first read used a synchronous canvas probe and the second could materialize the full plane. Another replay recorded 224 speculative translated copies, and both staging buffers were busy in 215 subsequent attempts. The traced requests reached snapshots without a prepared copy.

A scratch build mapped the full translated bank only when the CPU reached the halfword barrier. It eliminated the two synchronous downloads from this path and improved the grid replay. A variant also suppressed speculative translated copies and gave the same FPS in the traced run. The change retains their existing behavior for other submission patterns.

## Change

At a non-WebKit GE read barrier, an aligned two-byte request can map a complete translated depth plane when the snapshot has no prepared copy. The existing GPU conversion writes the plane in physical VRAM order and uses the same bounded staging pool as RGBA readback. The renderer links the mapped bytes to the immutable snapshot and leaves the existing VRAM owner responsible for publication. Any range that the CPU overwrites during the copy keeps the CPU value. Partial planes and mapping failures use the ordinary read path.

## Verification

The focused renderer regression failed on the previous code because the first halfword had no asynchronous preparation. The new path maps two distant requests with the same promise, checks the full plane against a depth pattern, and preserves a CPU write made while mapping is pending. The existing predictive-depth case runs the same comparison. An instrumented Chrome replay compared the mapped bytes with the original canvas download of the same retained snapshots. All 20,889,600 depth words matched across 150 snapshots. The production build, 1,832 unit tests, 15 server checks, 92 GPU edge checks, 43 GPU restore checks and six PSP graphics fixtures on Wasm passed.

The Chrome runs used split workers, Wasm, 4×, xBRZ and disabled post-processing. The test harness restored local race checkpoints and compiled code on demand. Warm FPS excludes the first 60 guest VBlanks. Each run recorded zero JavaScript dynarec compilations and zero Wasm compilation failures.

| Vineta K replay | Warm control FPS | Warm mapped-depth FPS | Slowest mapped-depth warm window |
| --- | ---: | ---: | ---: |
| Grid, 360 VBlanks, two pairs | 56.03–56.53 | 59.00–59.30 | 56.58 |
| Grid, 600 VBlanks, final build | 57.82 | 59.30 | 55.91 |
| Midpoint, 600 VBlanks, final build | 59.26 | 59.97 | 56.04 |

The final grid pair presented 596 images per run. Its longest startup interval fell from 163.82 ms to 149.10 ms. The midpoint captured 599 presentations per run. Its longest startup interval increased from 105.99 ms to 125.43 ms, within the 250 ms cold-frame threshold. The running game showed the same track geometry, depth and overlays in the inspected replays. The final frames differed slightly in position and animation timing.

## Execution metadata

- Date `2027-01-02`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
