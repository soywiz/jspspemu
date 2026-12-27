# Kernel module loads from guest buffers

## Change

- Restored `BA889C07` and `C6DE0B9C`. The two imports take the buffer and length in opposite orders, then share memory bounds checks, loader options and ELF loading.
- Copies the guest bytes before loading so segment writes and relocations cannot change the pending input. The existing ELF loader owns the mapped module, links its imports and releases its allocation on failure.

## Verification

- Two guest-stub regressions failed on missing imports and passed afterward on JIT and interpreter. Both load the unencrypted `modules/startoptions/child.prx` fixture from guest RAM. The tests cover invalid bounds and options, invalid ELF, input preservation and unloading.
- Build, 782 Node unit tests and four paired PSP module fixtures passed. The pinned reference audit reports 757 unresolved candidates. Loading into a caller-supplied memory block remains a separate unresolved operation.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
