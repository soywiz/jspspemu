# Interface network packet filters

## Problem

The emulated interface could queue ordinary Ethernet frames. The original interface driver also lets guest firmware register three callbacks for protocol traffic. Those registration imports and the callback decisions were missing from JSPspEmu.

## Change

Register and remove the three packet callbacks under their driver NIDs. For EtherType `0x88C8`, the receive path reads the subtype across the packet's data fragments and applies the firmware's minimum lengths. The consume callback can take ownership of a packet, and the receive filter can either queue it or release its buffers. The transmit path checks the packet's filter flag, releases rejected packets and keeps dequeuing until it can return a packet or the queue runs empty.

## Investigation notes

The Ridge Racer driver stores the receive filter, transmit filter and receive consumer in that order. The original firmware comparison initially showed a difference in reclaimed memory. The native reference run had still linked its free-chain import to HLE, so it was freeing native allocations through the wrong allocator. Linking the whole reference run to the original driver resolved the difference. Physical drop timing and packet callback behavior inside interrupts remain open.

## Verification

- The new guest test first failed on the missing registration import on JIT, interpreter and Wasm. It now covers fragmented subtype fields, successful delivery and consumption, rejected or short frames, consecutive rejected transmit packets, and callback removal.
- On the same three engines, synthetic frames passed through the original driver bundled with European Ridge Racer and through the HLE. Both paths agreed on which callbacks ran, which packets remained queued, and how much memory returned to the pool.
- Build and unit suites passed. Nine captured PSP tests covering event flags, semaphores, the VPL, offline Inet and Ad Hoc passed on each engine.
- The pinned audit reports 564 pending pairs and zero missing registrations. The two registrations were outside the pending count because Jpcsp marks them as unimplemented. Both queue exports remain partial for the firmware behaviors above.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
