# Indexed AVC details and supplemental information

## Change

- Implemented `sceMpegAvcDecodeDetailIndex` (0xAB0E9556) through the existing picture-detail writer. Index zero selects the decoded picture. A call for an unavailable index reports the AVC no-image error and leaves the picture fields untouched.
- Implemented `sceMpegAvcDecodeGetDecodeSEI` (0x6F314410) for the extended MPEG work-area modes described by Jpcsp 00ac4d6. It returns a pointer to the decoder's current supplemental information and uses the existing SEI writer to fill that guest buffer. The HLE exposes the one picture currently produced by its codec path.

## Verification

- Both guest engines originally failed at the missing SEI import after decoding the first AVC access unit. The regression now decodes the real PSP fixture with OpenH264 and exercises both new imports. It verifies the SEI flag and timestamp from the hardware reference, the returned MPEG work-area pointer, the 144-by-80 decoded image, and the behavior of an unavailable picture index.
- Build, 848 Node tests, and 12 local server tests passed. Four PSP fixtures passed on the JIT and two passed on the interpreter, including `video/mpeg/avcdetail` in both. The catalog also contains `video/mp4/mp4timing`, but has no matching hardware output file, so it could not be compared. Hardware behavior of the indexed call for an unavailable index remains unverified.
- The pinned audit reports 648 unresolved candidates, down two from the preceding checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
