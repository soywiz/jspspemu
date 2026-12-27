# DMACPlus system and Media Engine copies

## Change

- Four `sceDmacplus_driver` firmware NIDs now perform kernel DMA copies through the existing DMA transfer path. The privileged library accepts kernel memory ranges and the user library keeps its privilege check.
- The two `sceDmacplusSc2MeLLI` NIDs copy linked buffers from system memory into local Media Engine RAM. The driver validates the chain before any writes, including cycles, address ranges and unsupported transfer modes. The [firmware export table](https://pspdev.github.io/psplibdoc/modules/dmacplus.prx_sceDmacplus_driver.html) places these functions in the driver library, while Jpcsp lists the latter two in its `sceDmacplus` class.
- Linked Media Engine transfers use the contiguous mode implemented by the pinned Jpcsp reference. The transfer is synchronous and the current model leaves other channel modes unresolved.

## Verification

- Four MIPS guest regressions failed on missing imports and pass on both CPU backends. They check kernel-only access, the two real address spaces, discontiguous destination segments, linked buffers and rejection of a cycle without partial writes.
- Build, 823 Node tests, 12 server tests, four PSP DMA and codec fixtures on the JIT and two PSP fixtures on the interpreter passed. The pinned audit reports 690 unresolved candidates. The two linked-transfer NIDs still appear under Jpcsp's Java class rather than their firmware library.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
