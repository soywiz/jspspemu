# Map native translated depth for CPU reads

## Rotterdam firefight

Resistance: Retribution reads 16-bit depth from a 512 × 272 translated eDRAM plane after drawing. The CPU waits for the mapped snapshot even when it needs just one halfword. The renderer previously mapped a 32-bit plane, then copied and swizzled the full plane on the GE worker so subsequent CPU reads could use VRAM directly. The preceding profile measured 178 synchronous reads over 180 vblanks. [Rotterdam depth profile](./2026-12-28-resistance-native-wasm-vfpu-rng.md)

## Change

For a predicted read of a complete, aligned 512-wide depth plane, reuse the depth-to-texture conversion to write packed halfwords in physical eDRAM order. Map that copy and publish it when the CPU first reads the plane. The GE can still sample the original snapshot, and the memory layer preserves any newer CPU stores that overlap the mapped bytes. Split banks and partial rows use the existing readback path.

## Alternatives tested

- The main scene submissions had 31–79 trailing color-only batches after the final depth-writing batch. Starting the depth copy before those draws required an extra queue submission. At 4×, the warmed replay took 4.999–5.004 s with the split and 4.810–4.903 s in the control. CPU depth waits increased from 799–802 ms to 925–983 ms.
- A CPU-only copy loop that walked physical 16-halfword groups avoided per-group memory address lookups. Its warm runs took 4.839–4.858 s versus 4.859–4.921 s in the control. The cold windows overlapped. The GPU conversion saves half the mapped bytes and removes the CPU swizzle for this layout.

## Verification

- The WebGPU regression renders a varying depth pattern, checks every physical halfword against the eDRAM address mapper, and verifies that a newer CPU store survives. It fails on the previous build at the packed readback assertion. All 44 focused WebGPU depth, restore and strip cases pass.
- The production build, 1,160 unit tests, 12 serving tests and 10 selected GPU fixtures on Wasm pass.
- Compared 12 packed snapshots in the live 4× replay against the original linear readback of the same immutable snapshots. All 139,264 halfwords in each snapshot matched after translating to physical VRAM order.
- The first packed-readback trial presented 177 frames per run at 4× with the dedicated Wasm backend and xBRZ textures. The warmed windows took 4.697–4.742 s with packed depth and 4.804–4.840 s in the matched control. Guest depth-read sequences outside the controlled render test varied between replays, including between control runs.
- The production code repeated the warm comparison at 4.642–4.657 s against 4.704–4.713 s, with 354 packed snapshots per replay. Synchronous GE read processing went from 88–90 ms to 30–39 ms across 178 reads. The mapped GPU work still blocked the GE for 736–749 ms, and Resistance remains below full speed.
- An initial profiling run used an older instrumented CPU worker alongside the current compiler bundle. The returned Wasm modules could not link into the older CPU worker. Timings from that run were discarded and repeated with matching CPU and compiler builds.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
