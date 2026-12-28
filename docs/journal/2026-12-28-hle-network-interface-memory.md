# Network interface allocations and packet dequeue

## Change

- Implemented the network driver allocator and free imports in `sceNetIfhandle_lib` and `sceNetIfhandle_driver`. The imports share page-independent blocks from the guest user partition and retain allocation ownership across the two libraries. Unrelated or repeated frees leave the allocator unchanged.
- Implemented driver packet dequeue using the handle's first packet, last packet, and queue depth fields. It follows the packet-list link independently of the payload-chain link. The existing drop settings share their original state through explicit re-exports.
- PPSSPP and Jpcsp both allocate user memory for the internal functions. Jpcsp's handle and message records identify the queue fields. Its Java module is named `sceNetIfhandle`, while the firmware catalog places the new functions in the driver and internal libraries.

## Verification

- Both guest engines originally failed at the missing `15CFE3C0` import. The regression passes for both allocator libraries and checks ownership, reuse, invalid and empty queues, two real guest records, and neighboring bytes.
- Build, 887 unit tests, and 12 local server tests passed. Three PSP ad hoc fixtures passed on the JIT and two passed on the interpreter. The pinned inventory fell from 531 to 529 unresolved candidates. The driver dequeue NID and some driver aliases are outside the pinned pairs because Jpcsp reports them under its Java class name.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
