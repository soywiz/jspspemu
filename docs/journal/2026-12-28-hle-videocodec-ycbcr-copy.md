# Copy tiled video codec output to planar YCbCr

## Changes

- Implemented NID `D95C24D5`. It reads the video codec's eight tiled buffers in descriptor order from guest memory or Media Engine RAM and writes separate Y, Cb, and Cr planes.
- Factored the existing MPEG untile routine into a shared function so both entry points interpret the tiles identically. The low-level export writes the visible plane lengths used by PPSSPP. This path's padding behavior at widths such as 112 pixels remains unverified on hardware.

## Verification

- The new MIPS import test initially failed because the NID was missing. Both backends now reconstruct every sample of a 48 × 32 frame and preserve the bytes beyond each plane. A bad destination leaves the luma buffer untouched.
- The build, 906 unit cases, and 12 local server cases passed. The pinned `avcdetail`, `cscavc`, `cscvme`, and `me/vram/vram` fixtures passed on JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
