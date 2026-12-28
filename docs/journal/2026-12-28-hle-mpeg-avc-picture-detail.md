# Expose decoded MPEG pictures for the guest color converter

## Problem

PSP homebrew can omit the RGB output pointer when decoding an AVC frame. It queries `sceMpegAvcDecodeDetail2` for dimensions and eight tiled Media Engine planes and converts the picture with `sceMpegBaseCscAvc`. JSPspEmu rejected the absent framebuffer and returned its internal context address directly from the detail import. [PSP playback sample](https://forums.ps2dev.org/viewtopic.php?p=79305&sid=2ce13ba1d39588fd671f19ab418a77a4) · [PSP hardware playback notes](https://andrewaltimit.github.io/oasis-os/journal/07-psp-media-engine.html)

## Change

The MPEG decoder now accepts the absent RGB pointer for contexts with a Media Engine video codec. It tiles the decoded YCbCr pixels into aligned Media Engine buffers using the same allocator as `sceVideocodec`. The detail result writes a guest pointer to the existing AVC context with picture dimensions and plane descriptors. Decode Stop can hand off the remaining picture through the same path. Flush and deletion release the plane buffer.

The usual RGB path still writes its framebuffer. An explicit no-framebuffer decode provides the tiled plane descriptors. The detail record after direct RGB output and other firmware fields still need verification on a physical PSP.

## Verification

- The new guest sequence failed on all three engines when it first called `sceMpegAvcDecode` with a null RGB pointer. After the change JavaScript JIT, interpreter and native Wasm each use `sceMpegAvcDecodeDetail2` and `sceMpegBaseCscAvc` to recover the same five numbered RGB pictures, including the last picture drained by Decode Stop.
- A separate state round trip in each CPU mode captured the tiled output, flushed the decoder, observed the cleared descriptor, restored the state and converted the last picture again from Media Engine memory.
- The build passed with 1,132 unit tests and 12 web server checks. Six PSP hardware captures passed on the interpreter and native Wasm. They cover `video/mp4/avchold`, `video/mpeg/avcdetail`, `video/mpeg/cscavc`, `video/mpeg/cscmirror`, `video/mpeg/decoderepeat` and `video/mpeg/ringbuffer/avail`.
- The six full JIT integration shards on `fbb0db8c` initially passed 809 of 810 cases with Deno 2.9.9 and macOS WebGPU. The results were 243/243, 114/114, 113/114, 113/113, 113/113 and 113/113. One of eight trials in `net/adhoc/pair/ptpsegments` read two four-byte sends together. The same build passed that pair on a separate run. [Earlier timing difference](2026-12-28-hle-wlan-profile-persistence.md)
- The pinned audit reports 408 remaining entries, with 373 unregistered pairs, 10 local placeholders and 25 partial local implementations. The no-output decode path is exercised through the guest ABI. The remaining detail record differences stay in the partial inventory.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
