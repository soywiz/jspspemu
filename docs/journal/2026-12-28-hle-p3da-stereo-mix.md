# P3DA bridge PCM mix

## Change

- Implemented the P3DA core import. It reads the guest array of mono PCM pointers, applies the PPSSPP channel-count attenuation, and writes the signed mix to both interleaved stereo lanes. Null and invalid channel buffers are silent. The import charges guest CPU time through the existing scheduler.
- Jpcsp and PPSSPP both approximate spatial processing with stereo mixing. Jpcsp's sum has no channel attenuation. The P3DA init and exit calls remain pending because the pinned references do not provide a working lifecycle.
- The review table also records the JPEG and MP3 placeholders and PPSSPP's synthetic PSMF player-finish hook found while reviewing neighboring media imports.

## Verification

- Both guest engines originally failed at the missing core import. The regression checks exact synthetic PCM output for one and three channels, a silent or invalid input channel, invalid output and sample counts, and bytes outside the destination.
- Build, 902 unit tests, and 12 local server tests passed. Three PSP audio mixing fixtures passed on the JIT and two passed on the interpreter. The pinned references have no P3DA hardware capture fixture. The inventory reports 503 unregistered candidates, with 310 awaiting review.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
