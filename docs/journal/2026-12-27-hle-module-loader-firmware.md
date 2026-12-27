# Kernel module loader firmware exports

## Change

- Linked the firmware NIDs for kernel module loading, VSH path loading, disc LoadExec module loading and module startup to the existing loader and lifecycle code. The loader still applies its existing path, options and executable checks.
- Added lookup of a registered guest module by its module-info name. The lookup shares the registry used by module version queries and reflects unloading immediately.
- Buffer and preallocated-block module loading remain separate candidates. Path aliases do not select a different memory placement or change executable handling.

## Verification

- The guest-stub regression failed on the missing search export on both CPU backends before the change. It passed afterward on JIT and interpreter, using the unencrypted `modules/startoptions/child.prx` fixture to load through every new path NID, run lifecycle code through each start alias and verify search results before and after unloading.
- Build, 780 Node tests, 12 server tests and four paired PSP module fixtures passed. The first LoadExec test selector used the directory name. Its corrected selector, `modules/loadexec/loader`, passed with `startoptions`, `queryinfo` and `idlist`.
- Seventeen NIDs add 18 library/NID registrations in the pinned reference audit. The unresolved candidate count fell from 777 to 759.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
