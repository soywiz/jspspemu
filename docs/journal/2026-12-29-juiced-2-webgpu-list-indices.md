# Reuse WebGPU list indices in Juiced 2

## Problem

In the first HIN race at 4×, the GE worker recorded 65,757 conversions to triangle lists over 160 guest vblanks after a repeat load. These conversions allocated about 49 MB of transient index storage. Short strips and fans can contain repeated indices that maintain strip parity or connect parts of a mesh. The renderer wrote the three indices before checking whether the triangle was degenerate.

## Change

Give each renderer 64 KiB of scratch index storage for list conversion. The renderer consumes the indices and copies their bytes to the geometry upload before the next batch can reuse the scratch buffer. Conversions that exceed the scratch capacity allocate their own storage. Standalone callers still receive independent storage by default. Check the three source indices before writing the result and retain both the original strip parity and the GE's last-vertex convention for flat shading.

## Verification

- The new regression failed on the old allocation path. It covers scratch reuse for strips and lines, winding across degenerate connectors, flat shading, oversized output and unchanged passthrough indices. An independent comparison with the old converter matched all 307,878 generated sequences, including 32 oversized inputs.
- In six alternating Node.js trials of 131,072 synthetic conversions, the old path took 106.8–117.2 ms and the new path took 62.6–67.9 ms. All output checksums matched. These are CPU measurements of list conversion.
- The production build, all 1,301 unit tests and all 12 serving checks passed. Eight PSP graphics fixtures passed on both Wasm and the interpreter. The fixtures cover indexed primitives, continuation, strip and fan winding, lines, culling and near-plane clipping.
- In the 360-vblank Chromium comparison at 4× with Wasm and xBRZ, the reference ran at 58.24 FPS on both warm runs. The new path reached 58.94–59.32 FPS warm and 60.33–62.14 FPS in turbo, against 59.78–60.10 in the turbo controls. Every run presented 359 frames and matched the final canvas fingerprint. The new cold runs still took up to 116 and 240 ms for a single interval, so this change does not establish a cold-start improvement.
- In the 600-vblank replay with acceleration and steering, the new normal-speed repeat loads averaged 58.69–59.06 FPS against 58.78–58.98 FPS in the controls. Turbo reached 67.01–67.27 FPS against 66.49–66.86, with matching final turbo captures. One turbo control presented 598 frames and the other 11 runs presented 599. The normal-speed captures also differed between controls. Both comparisons recorded zero JavaScript dynarec regions and zero Wasm failures. Juiced 2 remains in the slow category.

## Other trials

An unrolled byte comparison and a reused typed array for WebGPU dynamic uniform offsets produced the same captures as the controls. Warm 160-vblank throughput overlapped. Reusing the index buffer on its own also produced overlapping warm and turbo times over 600 vblanks.

A separate warm trace copied 373.92 MiB of local transfer data in 640 nonempty packets spanning seven sizes. Recycling packets by size still copies the same data. Two repeat loads ran at 58.14–58.61 FPS against 58.69–58.79 in the controls. Another prototype extended the shared texture-plane vertex cache to triangle lists. The trace counted about 192,000 duplicate references eligible for that cache before early exits, and repeat loads reached 58.47–58.64 FPS. The packet pool and expanded texture-plane cache stayed experimental.

The matrix command trace counted 606,720 world and 668,160 view matrix words over the warm interval. None came from prefetched command snapshots. An optimization confined to immutable snapshots would miss this scene.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
