# PSP streaming AAC imports

## Change

- The 13 `sceAac` streaming exports allocate guest resources, manage stream IDs, accept ADTS data in a guest ring buffer, and write PCM through the existing AAC-LC decoder. Streams track file position, sample count, output buffers, loop count, and playback reset.
- Resource allocation follows Jpcsp's memory size per ID and is released on termination or utility module unload. The decoder accepts mono and stereo AAC-LC and reports errors for unsupported or malformed packets. PCM timing follows the reference delay. Low-level AAC imports and hardware timing remain unverified.

## Verification

- Guest regressions first failed on missing imports. Both CPU backends now decode 103 frames from the existing PSP fixture across five ring boundaries, check nonzero PCM and sample counts, and verify resource exhaustion, rewind, looping, and malformed input.
- The initial interpreter fixture allocated the AAC workspace over its test program. Reserving the import stubs in the guest allocator reproduced the normal application memory layout and made both backends exercise every call.
- Build, 842 Node tests, and 12 local server tests passed. Five PSP codec and stream fixtures passed on the JIT and two passed on the interpreter. The PSP fixture set exercises AAC through the lower-level codec API. The new guest tests cover the streaming exports directly.
- The pinned audit reports 661 unresolved candidates, down 13 from the network configuration checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
