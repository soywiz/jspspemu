# Verify a Fired Up match with the shared multiplayer demo

## Verification

- Ran the European Fired Up disc and its shared demo in two Chromium pages using the Wasm CPU backend, WebGPU, a local Nostr relay for discovery and WebRTC for data. The receiver opened Game Sharing in Settings, found Fired Up without entering a code and booted the 7,451,232-byte multiplayer PBP. The copy had SHA-256 `ac867aa3aa8b05a5a70ea61ccc661607a4edb3bfa67e2d028cec34f2d7bd2cf9`.
- Kept the shared copy running and reloaded the full game on the sender. In Multiplayer, the sender created a lobby for eight players. The shared copy saw this lobby as a downloadable game and joined. Both titles used the retail adhoc product `UCES00015`. The guest could join an ordinary multiplayer session after receiving the program through the system Game Sharing group.
- Started Arctic Deathmatch with two players. The sender transferred the level through adhoc PTP. Both players reached vehicle selection, entered the map and showed the match timer. The guest displayed the remote player marker. The run covered lobby discovery, joining, level transfer and entry into the live match. A match through to its final results and physical PSP interoperability remain unverified.

## Investigation notes

- The sender stayed on the Share submenu after the original transfer. The utility reached status 3, accepted `ShutdownStart`, passed through status 4 and returned to status 0. Both result fields were zero and `sceNetAdhocMatchingTerm` returned success. The game continued polling `sceNetAdhocctlGetState`. It also received the Down and Triangle button bits in successful `sceCtrlReadBufferPositive` calls. Refocusing the player and reopening and closing the emulator menu did not restore navigation in the game.
- In a separate run, invoking the existing adhoc disconnect entry point after transfer changed the state reported to the game from Connected to Disconnected. The submenu continued to ignore navigation. The sender was restarted for the successful lobby test. Returning directly from the Share submenu to normal multiplayer remains unresolved.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Exact model `Unavailable (not exposed by runtime)`
