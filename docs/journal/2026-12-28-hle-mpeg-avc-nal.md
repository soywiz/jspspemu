# Decode MP4 NAL access units through sceMpeg

## Problem

`sceMpegGetAvcNalAu` (`11F95CF1`) was missing. The pinned PPSSPP and Jpcsp handlers are inert. PSP homebrew passes a 32-byte descriptor with the MP4 sample, NAL length field width and SPS and PPS buffers. The earlier Jpcsp implementation records that the PSP writes zero timestamps for this call. [Firmware export](https://pspdev.github.io/psplibdoc/modules/mpeg.prx_sceMpeg.html) · [PSP playback sample](https://forums.ps2dev.org/viewtopic.php?p=79305&sid=2ce13ba1d39588fd671f19ab418a77a4) · [Earlier Jpcsp implementation](https://www.javatips.net/api/jpcsp-master/src/jpcsp/HLE/modules/sceMpeg.java)

## Change

The import validates the guest buffers, converts length-prefixed NAL units to Annex B and stages the result for `sceMpegAvcDecode` or `sceMpegAvcDecodeYCbCr`. Modes used by the PSP sample include both parameter sets on the first frame and the sample alone on subsequent frames. The HLE exposes the source address and size in the AU, following the earlier Jpcsp adapter, and keeps the converted bytes with the MPEG context. Reinitializing the AU or flushing the decoder clears the prepared packet. Both guest RAM aliases resolve the same prepared data.

The PSP example also calls the decoder with a null RGB destination and converts the returned tiled planes separately. That path requires the two-argument `sceMpegAvcDecodeDetail2` output record. The inventory now records those two existing MPEG exports as partial. The PSP hardware layout of the prepared elementary stream and the individual mode bits still need hardware verification. [PSP hardware playback notes](https://andrewaltimit.github.io/oasis-os/journal/07-psp-media-engine.html)

## Verification

- The new guest regression initially failed at the missing import in JIT and interpreter. Both now decode the bundled `ref1.mp4` fixture through the new import. The first three calls leave the frame pending, the next 57 return frames 0 through 56, and stopping drains frames 57 through 59 in the same order as the PSP capture. The test reads the encoded frame number from the decoded RGB pixels.
- The regression also tests a malformed NAL and the uncached AU alias. A ringbuffer-backed context takes the same NAL descriptors and produces RGB pictures with the decoded dimensions in `sceMpegAvcDecodeDetail`.
- Before incorporating the concurrent headless Wasm change, the build passed with 1,129 unit tests and 12 web server checks. The pinned inventory now has 373 unregistered entries, 10 local placeholders and 26 partial local implementations. The NAL export left the list and the two newly recorded MPEG cases brought the total to 409.
- After rebasing onto native headless Wasm, the build passed with 1,132 unit tests and 12 web server checks. The AVC and MP4 callback regressions passed in JavaScript JIT, interpreter and Wasm. Five hardware captures passed on the first revision in all three modes. The same captures passed again with native headless Wasm on the rebased revision. They cover `video/mp4/avchold`, `video/mpeg/avcdetail`, `video/mpeg/decoderepeat`, `video/mpeg/ringbuffer/avail` and `video/psmfplayer/getvideodata`.
- Targeted guest probes verified the two open MPEG cases on all three engines. A null RGB destination returns `ERROR_MPEG_INVALID_VALUE` before decode. The two-argument detail call returns the internal context address in the result register instead of writing the requested output record pointer.
- The six full JIT integration shards before the concurrent Wasm rebase passed 810 of 810 cases in one run on Deno 2.9.9 and macOS WebGPU. The results were 243/243, 114/114, 114/114, 113/113, 113/113 and 113/113. The [follow-up](2026-12-28-hle-mpeg-avc-picture-detail.md) implements the no-framebuffer path identified by the probes.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
