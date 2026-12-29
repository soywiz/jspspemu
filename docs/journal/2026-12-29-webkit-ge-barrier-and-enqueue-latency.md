# Measure WebKit GE barrier and enqueue latency at 4×

## Investigation

Restored the same Chains of Olympus menu checkpoint for each trial in headless WebKit with the Wasm CPU, 4× rendering and native-size textures. Each sample advanced 300 guest vblanks. The two barrier controls counted 1,680 and 1,732 `PRIM` texture dependencies over 160 and 165 frame completions, plus one `TRXKICK` transfer dependency per completion. Palette loads and GE instruction reads triggered zero barriers in these samples. The GE worker yielded across the draw promises. The affected list resumed once the required output was available.

The renderer can keep a previous result resident and queue its consumer in the same GPU queue. A CPU-visible read still needs the required bytes. Independently of those dependencies, the renderer bounds queued work with submission fences. A trial stopped closing a fence group at each new display frame while keeping the 32-submission and 8 MiB upload bounds. In the table, FPS counts displayed images and fence wait sums time explicitly awaited by the GE worker.

| Path | Presented FPS | Median GE list wall time | Fence wait per sample |
| --- | ---: | ---: | ---: |
| Original | 31.7–32.8 | 29.26–29.60 ms | 3,398–3,503 ms |
| Bounded fence groups spanning flips | 32.6 | 6.24 ms | 48 ms |

With the longer groups the game's main thread still spent 4.17 of 5.00 seconds waiting in `sceGeListSync`. Combining the fence change with a shared list-completion path removed the ordered list-sync requests and gave 34.7 FPS, against 33.7–34.3 in its surrounding controls. Shared completion alone gave 33.6 FPS. The combined run moved waiting into synchronous enqueue acknowledgements.

In a separate combined run, matched timestamps placed 1,474 ms of aggregate time across 171 enqueues between CPU post and GE port handler entry. Median was 2.64 ms and p95 was 24.96 ms. From arrival to dispatch, GE handling, and CPU wake after acknowledgement each took a median of 0.06 ms or less. Relaying the same requests through the page yielded 35.4 FPS against two direct runs at 34.7, with higher total measured enqueue wait. Another trial made a shared-memory enqueue conditional on the older ordered messages having finished and retained the ordinary port wake. Zero of 201 enqueues qualified. A second run showed unfinished `finishWrites` messages in 183 of 186 cases and unfinished `vblank` messages in 148. Their ordering matters for VRAM updates and scanout.

Changing the GE resume time slice to 24 ms or adding a zero-delay resume task also fell within the control range. All variants were measured as scratch builds. The production paths still use the existing bounded waits and ordered command handling.

## Verification

These are headless WebKit checkpoint measurements. The installed Safari automation session could not be reopened for this set, so the results do not establish native Safari throughput or memory behavior for the prototypes. The earlier installed Safari comparison is recorded in [the enqueue dispatch entry](2026-12-29-webkit-ge-enqueue-dispatch.md). Before changing the fence policy, test whether memory stays bounded in a prolonged native session. Before changing the command transport, verify that VRAM writes, scanout and GE callbacks retain their order.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
