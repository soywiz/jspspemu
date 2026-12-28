# Discover PSP Matching2 servers over the infrastructure relay

## Problem

Matching2 could allocate context IDs, but a guest could neither start discovery nor read its local server list. PPSSPP requests a public per-title matching directory and parses basic server information. Its local list returns generated IDs. Jpcsp changes the context state and leaves discovery unimplemented. [PPSSPP Matching2 module](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceNp2.cpp) · [Jpcsp Matching2 module](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceNpMatching2.java)

## Change

Matching2 retains the communication title for each context and uses the existing infrastructure DNS, virtual TCP, and HTTP framing code to retrieve its public directory. The request belongs to the system so a guest HTTP shutdown leaves it running. A bounded response parser checks the returned title and agent entries. The local list returns the unique numeric agent IDs it discovered as 16-bit guest values. Stopping, destroying, or terminating a context cancels its lookup and discards its directory.

The imports remain partial. The directory was supplied by a local relay test. The title hostname must resolve to a peer on the configured virtual subnet. A live matching service, the firmware callback sequence, and the mapping between directory agent IDs and official server IDs on a physical PSP remain unverified.

## Verification

- The new two-console relay test failed at the missing start import on all three backends. It now verifies the title-specific DNS and HTTP exchange, output bounds, a mismatched directory and a 404, guest HTTP shutdown during discovery, cancellation, retry, and termination while a request is pending. Two contexts keep distinct server lists.
- The normal headless loader ran a MIPS ELF that opened its network stack, created a Matching2 context, discovered two server IDs from another emulated PSP and stopped the context. JavaScript JIT, interpreter and Wasm all returned the expected IDs and status.
- After leaving the relay, a portable state restored the discovered IDs and the context's stop operation in each backend. The first state probe bound dynamic objects after connecting and left standalone display timers active. Preparing the bindings at startup and pausing the display timers, as in the portable-state suite, let the probe exercise restoration of the Matching2 state.
- The production build, 1,181 unit tests and 12 serving tests passed. The two existing HTTP relay cases and all three Matching2 relay cases passed. The HTTP and NP Auth PSP captures matched in all three backends.
- After rebasing onto the Wasm VFPU change, the published build at `a5b7f4aa` passed the production build, 1,183 unit tests, 12 serving tests, and the headless ELF in all three backends. Selecting `net/inet/pair/lan` initially looked for a nonexistent single-console PRX. Selecting `net/inet/pair/lan_host` ran both peers. The LAN capture, the three HTTP and NP Auth captures, and the VFPU vector capture all passed on each backend.
- The six full JIT integration shards passed 814 of 815 cases. `threads/scheduling/scheduling` had the previously observed vblank marker and thread ordering variation. The same published bundle passed two isolated runs of that case. [Earlier scheduling run](2026-12-28-hle-latest-network-profile.md)
- The audit records 358 unregistered pairs, eight local placeholders and 48 partial implementations. Three Matching2 exports moved to partial, leaving 414 total pending pairs.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
