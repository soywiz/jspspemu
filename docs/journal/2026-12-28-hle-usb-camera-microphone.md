# USB camera microphone PCM transfers

## Change

- Implemented the extended PCM microphone setup (0x2E930264) and blocking read (0x36636925), including 48 kHz mono input. Both camera read paths complete on the guest clock and copy samples from the host microphone port. The disconnected path supplies timed silence.
- Stopping the camera microphone cancels pending capture and releases its host input request. A standalone USB microphone or audio capture can retain its own request.

## Verification

- Both guest engines originally failed at the missing setup import. Each now verifies the 48 kHz deadline, exact signed PCM values from synthetic host samples, output bounds, and that stopping a pending read leaves its destination intact. The existing silent-read test now exits host idle before advancing exactly to the guest deadline, so host scheduling cannot change the measured interval.
- Build, 864 Node tests, and 12 local server tests passed. Three PSP audio fixtures passed on the JIT and audio input passed on the interpreter. No physical camera microphone was used. The pinned references do not provide working packet-mode capture, and the new setup reports that mode as unsupported. The pinned audit reports 624 unresolved candidates.
- After integrating the concurrent WebGPU filtering change, the build, 864 Node tests, 12 server tests, and the PSP specular-lighting, mipmap and audio-input fixtures passed.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
