# Retain MPEG picture planes after RGB decoding

## Problem

`sceMpegAvcDecodeDetail2` returned an empty plane descriptor after `sceMpegAvcDecode` wrote an RGB framebuffer. The same query already produced tiled planes when the RGB destination was omitted. The pinned Jpcsp implementation reads the decoded plane descriptor to generate its RGB output. The PSP hardware capture for `video/mpeg/avcdetail` also reports decoded-picture dimensions and status after RGB output. [Earlier plane output change](2026-12-28-hle-mpeg-avc-picture-detail.md) · [PSP playback sample](https://forums.ps2dev.org/viewtopic.php?p=79305&sid=2ce13ba1d39588fd671f19ab418a77a4)

## Change

Retain the latest decoded YCbCr picture in MPEG contexts that have a Media Engine video codec. Tile it into Media Engine memory on the first detail query. After the guest receives the record pointer, update the planes when later pictures complete, including Decode Stop. This lets the guest retain the same record across decodes. Flush clears the published count and descriptors and releases the plane storage. The standalone raw AVC path still uses its existing picture queue.

RGB decoding through the Media Engine context now retains one planar picture. Tiling is deferred until the guest requests the detail record. The firmware-private words of the VSH record remain unverified.

## Verification

- The guest test initially found empty plane pointers after the first RGB frame on JavaScript JIT, interpreter and Wasm. All three now recover frames 0 through 4 with the PSP color converter after RGB output, using the same stable record after the first query. They also verify Decode Stop, flush and the existing no-framebuffer path.
- A separate state round trip in all three modes saved the RGB picture before its first detail query, flushed, restored and converted the staged picture. The first probe created the flush import stub after saving RAM, leaving its host fixture cache out of sync after restore. Registering the stub before saving made later flush calls exercise the restored guest normally.
- At `1580b203`, the build, 1,133 unit tests and 12 web server checks passed. Six PSP hardware captures passed on the interpreter and native Wasm. They cover `video/mp4/avchold`, `video/mpeg/avcdetail`, `video/mpeg/cscavc`, `video/mpeg/cscmirror`, `video/mpeg/decoderepeat` and `video/mpeg/ringbuffer/avail`.
- The six full JIT integration shards passed 808 of 810 cases on the first run with Deno 2.9.9 and macOS WebGPU. The results were 242/243, 113/114, 114/114, 113/113, 113/113 and 113/113. `threads/scheduling/scheduling` differed in vblank and thread result ordering. `threads/scheduling/callcosts` measured 50–90% of a mono ATRAC decode interval for the lower-priority thread, against more than 90% in the capture. Both cases passed separately on the same bundle after the full run. [Earlier vblank timing variance](2026-12-28-hle-latest-network-profile.md) · [Earlier ATRAC timing variance](2026-12-28-hle-http-response-cache.md)
- The pinned inventory fell from 408 to 407 entries, with 373 unregistered pairs, 10 local placeholders and 24 partial local implementations. The verified RGB and no-framebuffer paths remove `CF3547A2` from the partial list.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
