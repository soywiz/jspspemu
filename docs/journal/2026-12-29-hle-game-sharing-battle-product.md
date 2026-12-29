# Restore the guest's Ad Hoc product for multiplayer after Game Sharing

## Problem

After the European Bomberman share boots, the sender and receiver register the retail product `ULES00469` and connect to the shared battle group `hbomSH`. The receiver's HLE kept the system product from the earlier `GameShar` transfer group and looked for the battle under a different directory topic. Both guests entered their battle menus, but the joiner's group list stayed empty.

## Change

Preserve the product and BSSID of the original transfer group while discovering it or joining it by name. When the game connects to a different group, select the product registered by the guest and reopen any existing transport that used the transfer product. The adapter still uses the guest's real group name and registered product for gameplay.

## Verification

Browser traces reproduced the mismatched topics after a successful transfer between the same sender and recipient. The focused regression failed against the published discovery build and passed after the change. It also checked that scanning and joining the original group still selects the sender's advertised BSSID.

With the same Bomberman disc and its received copy, the browser built a second WebRTC data channel for the shared battle group. Both sides completed matching and displayed both players in the lobby. Both humans then entered the standard battle stage, where moving the recipient's character changed its position on both displays. The real game was tested locally with the Wasm backend and a private relay. Its assets and captures stayed outside the repository. [Bomberman PSP manual](https://www.scribd.com/document/1078825956/Bomberman-USA)

The build, the seven Game Sharing tests, 1,462 unit checks, and 14 local server checks passed. The full integration catalog passed across the serial and parallel runs, covering 681 PSP fixtures and 144 standalone checks. The browser Ad Hoc pair still matched both PSP transcripts. The reference audit retains both utility exports as partial, since other titles, PSP hardware interoperability, and guest upload callbacks require separate verification.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
