# Verify default WebRTC ad hoc after updating main

The earlier player on port 8001 sent its ad hoc discovery to `/adhoc`, which returned HTTP 404. Updated to merge `6a1b8e8b`, installed locked dependencies and rebuilt the player. Confirmed port 8001 serves the bundle with the Internet P2P default.

Ran the basic PSP pair through the browser harness in two isolated Chrome contexts. Both consoles matched the PSP transcripts with real WebRTC host candidates, a loopback signaling relay and separate CPU and GPU workers. This check covers the data channel and game protocol without a same-origin WebSocket relay. The separate signaling channel still uses WebSocket. The user also confirmed a synchronized Puyo Pop Fever match between two Chrome windows on localhost. No separate-network or restrictive-NAT test was performed.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
