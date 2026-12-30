# Restart ad hoc after closing the network library

## Problem

WipEout Pulse initializes ad hoc when entering its multiplayer menu. On exit it deletes its PDP socket, terminates ad hoc control and calls `sceNetTerm`. It omits `sceNetAdhocTerm`. Selecting Extras → Compartir juego then calls `sceNetAdhocInit` again. The old emulator returned `0x80410713` because the previous ad hoc allocation survived. The game immediately returned to Extras and the second console never discovered an offer.

The pinned PPSSPP implementation handles this sequence at the parent network shutdown and explicitly names WipEout Pulse. The pinned Jpcsp implementation tracks ad hoc initialization, but its parent shutdown returns immediately. [PPSSPP network teardown](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp#L995), [Jpcsp network teardown](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNet.java#L239)

## Change

`sceNetTerm` runs the existing matching, socket and ad hoc control cleanup for libraries present in the session. This stops active matching tasks, closes sockets, cancels pending operations and leaves the current group. The cleanup also frees the socket library's kernel allocation, so the next guest call can initialize it again. The standalone HLE termination calls use the same cleanup and keep their own syscall timings.

## Verification

- The guest regression reproduced `0x80410713` through the emulated import on JavaScript JIT, interpreter and Wasm. It now checks the WipEout Pulse sequence, implicit control and matching shutdown, kernel RAM recovery, and reusing a PDP port and its reset socket ID. The focused suite passed 9 of 9.
- The European WipEout Pulse disc was opened in Chromium with WebGPU and Wasm. After visiting and exiting the ad hoc menu, the same Extras action advertised the game to a second tab without a code. Both tabs reported transfer progress and reached 100%. The receiver opened the 6,922,208-byte PBP and reached the shared game's own main menu. The test used the normal player UI, WebRTC and a local signaling relay.
- A follow-up on `7bbb4852` verified the full disc and the received demo racing together. The disc first hosted Talon's Junction White, which the demo discovered and declined because that circuit is unavailable in the shared build. The demo then hosted its available circuit, Moa Therma White, and the disc joined. Both saw `G-S` and `AAA` in the same lobby, reached the starting grid and responded to acceleration in the race.
- The build passed. The captured `net/adhoc/socketids`, `net/adhoc/loopback`, `net/adhoc/ctlinit`, `net/adhoc/apctlinit` and `net/primary/ether` cases passed on all three engines. Those captures include explicit teardown as well as lobby restarts. The new guest regression checks the omitted ad hoc termination directly.
- A first unit run alongside the integration suite failed once on the silent USB camera microphone deadline. A separate rerun passed all 1,515 unit tests and 14 server tests.
- Regenerating the inventory against PPSSPP `29f0a23` and Jpcsp `00ac4d6` reproduced the checked-in ledger of 532 pending pairs.

Before and after selecting the same sharing action after leaving multiplayer, using the same game, profile, viewport and Wasm backend.

![WipEout Pulse falls back to Extras after selecting Compartir juego](images/2026-12-30-hle-net-term-ad-hoc-restart/before.png)

![WipEout Pulse waits for a Game Sharing request after selecting Compartir juego](images/2026-12-30-hle-net-term-ad-hoc-restart/after.png)

## Remaining risks

The exact physical PSP timing for implicit teardown and direct discovery by a physical PSP remain unverified. Infrastructure shutdown has a separate lifecycle and was outside this reproduction.

## Execution metadata

- Date: 2026-12-30
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
