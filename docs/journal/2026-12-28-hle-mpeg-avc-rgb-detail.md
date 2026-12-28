# Retain MPEG picture planes after RGB decoding

## Problem

`sceMpegAvcDecodeDetail2` returned an empty plane descriptor after `sceMpegAvcDecode` wrote an RGB framebuffer. The same query already produced tiled planes when the RGB destination was omitted. The pinned Jpcsp implementation reads the decoded plane descriptor to generate its RGB output. The PSP hardware capture for `video/mpeg/avcdetail` also reports decoded-picture dimensions and status after RGB output. [Earlier plane output change](2026-12-28-hle-mpeg-avc-picture-detail.md) · [PSP playback sample](https://forums.ps2dev.org/viewtopic.php?p=79305&sid=2ce13ba1d39588fd671f19ab418a77a4)

## Change

Retain the latest decoded YCbCr picture in MPEG contexts that have a Media Engine video codec. Tile it into Media Engine memory on the first detail query. After the guest receives the record pointer, update the planes when later pictures complete, including Decode Stop. This lets the guest retain the same record across decodes. Flush clears the published count and descriptors and releases the plane storage. The standalone raw AVC path still uses its existing picture queue.

RGB decoding through the Media Engine context now retains one planar picture. Tiling is deferred until the guest requests the detail record. The firmware-private words of the VSH record remain unverified.

## Verification

- The guest test initially found empty plane pointers after the first RGB frame on JavaScript JIT, interpreter and Wasm. All three now recover frames 0 through 4 with the PSP color converter after RGB output, using the same stable record after the first query. They also verify Decode Stop, flush and the existing no-framebuffer path.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
