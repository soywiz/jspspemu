# Reuse CLUT snapshots across different load sizes

## Profile

A Chrome sample of the late first HIN race attributed about 150 ms of GE self time to byte comparisons over 180 guest VBlanks. Texture-source validation accounted for 84.5 ms of that time. The separate CLUT load path spent about 53 ms allocating new palette snapshots. A probe across 240 guest VBlanks saw about 290,000 CLUT loads, alternating between 64 and 1,024 bytes. Resetting the snapshot cache on a size change led to tens of thousands of repeated allocations.

## Change

Index immutable palette snapshots by the address and size of the load. Compare the loaded bytes against the GE bus. A sequence of same-size loads leaves the suffix intact. A hit from an earlier sequence requires an exact match of the preserved suffix too. Hold at most 512 snapshots per CLUT and start a fresh cache when a restored palette replaces the current one.

The instrumented prototype verified the complete suffix on 272,353 snapshot reuses, including 77,489 across size changes. Moving the clipper’s float24 position truncation to the raw float32 word had overlapping timings. A palette variant that compared only up to the largest prefix written since restore added bookkeeping and reached 50.13–50.85 FPS alongside 50.08–50.72 FPS in its controls. The full suffix comparison is simpler.

## Verification

- The new regression fails in the former same-size cache. It verifies both load sizes, changed suffixes at two lengths, snapshot immutability and restoration. An independent byte model checked 25,000 loads, including 2,255 short reads, 197 invalid addresses and 258 retained snapshots. The differential harness first used a test address beyond the valid scratchpad and was corrected to exercise a short read inside it.
- The production build, all 1,827 unit tests, 15 server checks and six PSP CLUT and mipmap fixtures on each of Wasm and the interpreter passed.
- Three alternating Chrome replays at 3× from guest VBlank 12,915 each presented 239 images. After the first 60 VBlanks, the controls ran at 49.96, 50.63 and 50.23 FPS, and production ran at 51.00, 50.70 and 49.93 FPS. All six final scene crops matched pixel for pixel. The new build’s longest VBlank intervals were 188.09–192.99 ms. All six runs used demand-only Wasm and reported zero JavaScript dynarec compilations and zero Wasm failures. The late dense segment still falls short of a sustained 55 FPS.
- Single runs at 1×, 2× and 4× from the same checkpoint reached 49.11, 50.46 and 47.40 FPS after the first 60 VBlanks, with cold peaks of 192.61–195.59 ms.
- A second Chrome check used the Driver 76 street checkpoint at 4×. The control and new build both presented 238 images across 240 guest VBlanks, with 58.04 and 58.02 FPS after the first 60 VBlanks. The final crop matched in 99.93% of pixels. Exact rendering equivalence for Driver 76 remains unverified.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
