# Default Internet ad hoc with split workers

## Problem

The first Internet ad hoc implementation selected the renderer-only worker path to keep WebRTC on Window. This moved the CPU onto the page even on isolated deployments that normally run two workers.

## Change

The player defaults to Internet P2P and accepts `?adhoc=ws` for the same-origin relay. The execution selector once again follows isolation, worker preferences and the GE override. Opening the player creates no relay connection. During a split-worker launch the controller transfers a dedicated MessagePort to the CPU worker. The worker keeps PSP socket state and timing. Window owns the browser transport and closes it on game replacement, failure or termination. Radio session and operation IDs reject stale callbacks. Bounded packet transfers preserve shared guest memory and packet order.

## Verification

- Static build, 697 unit tests and 12 serving tests passed. The new port test exercises cancellation, stale replies, session replacement, ordered packet snapshots from shared memory and teardown.
- Two isolated Chromium contexts launched upstream PSP programs from the ordinary player URL with no transport override. Both reported active emulator and GPU workers. The basic, Discover and GameMode pairs matched their reference transcripts with the local signaling relay and mock data channel.
- The basic pair also passed with the real local WebSocket server and both workers, and with mock P2P on a page without isolation using the normal main-thread fallback. The settings test verified the default, no idle relay connections and the WebSocket override after reload.
- The real RTC run again exchanged an offer and answer without ICE candidates under the managed Chromium UDP policy. It could not establish a peer. Public relays, actual SCTP traffic and play across networks remain unverified.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model GPT-6
