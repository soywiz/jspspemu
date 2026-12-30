# Deliver Ethernet interface events to the guest network worker

## Problem

The PSP driver lacked the notification export used to post per-device events. Guest code also lacked driver entry points for looking up an interface by name, reading its MAC address and accessing its opaque context.

## Change

`sceNetFlagIfEvent` appends a 16-byte record to the guest interface queue in the network pool. It signals the registered event flag after linking the new record. The HLE release path reclaims queued notifications when the interface is destroyed. Four driver exports expose the registered name lookup, six-byte MAC and context word. Their NIDs are exported by `sceNetIfhandle_driver` in the original module.

## Investigation notes

Calling Ridge Racer's original worker setup helper initialized the worker but left the higher-level `pspnet` interface list empty. The named device ioctl returned `ENXIO`. Calling the original public `sceNetInit` entry point initialized both layers and made the attached interface available to the ioctl handler.

## Verification

- The guest regression failed on the missing name lookup on JIT, interpreter and Wasm before the implementation. It now checks kernel flag wakeup, the guest queue layout, event order, disabled notifications, name lookup, MAC and context, and pool reclamation.
- The original `pspnet.prx` from the local European Ridge Racer disc ran its public `sceNetInit` and `sceNetTerm` with the original driver and with the HLE driver on all three CPU backends. Its own ioctl handler registered the event flag and read the queued notifications in order. Both drivers returned the same events, identity and available pool bytes after reading the queue. This comparison exercised the original network modules. Physical device timing, duplicate names after handle reuse and a multiplayer race remain unverified.
- The production build, 1,619 unit tests and 14 server tests passed. Nine PSP autotests covering event flags, semaphores, the variable pool and Ad Hoc passed on each CPU backend.
- The pinned PPSSPP and Jpcsp audit still reports 564 pending reference entries and zero unregistered entries. Jpcsp flags these five entries as unimplemented. The separate review ledger records the verified firmware exports.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
