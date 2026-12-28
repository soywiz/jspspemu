# Measure GE index generation and WebGPU uploads in Spider-Man 3

## Investigation

Replayed vblanks 8818 through 8944 from the European Spider-Man 3 combat save in Chromium at 4× with xBRZ. The instrumented first load matched the reference capture, 378 enqueues, and 156 presentations. The worker counters include save restoration and the lead-in. Instrumentation added substantial time, so this run measures the workload rather than replay throughput.

The renderer staged 286.8 MB of vertex bytes and 106.9 MB of 32-bit indices. Only 1.2 MB of indices were simple increasing sequences. Shader-pulled strips accounted for 94.7 MB of the index traffic, including their degenerate connectors. The CPU generated 17.76 million sequential indices over 3.11 million calls. Of those calls, 2.94 million emitted fewer than 16 indices. All measured draws came from geometry without guest index arrays.

Over 785 uploads per buffer, the WebGPU worker spent 131 ms submitting 394.3 MB of geometry writes and 67 ms submitting 204.3 MB of uniform writes. Those times are host calls to `writeBuffer`. They do not measure GPU execution or frames presented.

## Index width comparison

The prototypes wrote pairs of 16-bit strip indices into the existing WebGPU storage buffer. The shader decoded the two words covering each triangle. One variant checked each input index before packing. The other restricted packing to unmerged strips without guest index arrays and bounded the position of vertices by the input byte span.

The second-load control median was 2,670 ms. The byte-span variant reduced uploaded indices by about 50 MB per replay and took 2,703 ms. The per-index validation variant took 2,769 ms in its one matched second-load window. The corresponding first loads were about 2,945 ms for the control, 2,942 ms for the byte-span check, and 3,030 ms for the per-index check. Two windows with fewer presentations also had different captures and were excluded. All ten included captures were byte-identical.

## Initial index generation comparison

Using local indices and offsets with an unrolled three-index case reduced the second-load median from 2,671 to 2,647 ms in a balanced Chromium comparison. Combining adjacent plain triangle lists with preexisting strip indices exercised no eligible batches in this replay. The comparison excluded one combined-path replay that produced 372 enqueues and 154 presentations. The repeated vertex indices on this scene come from a different strip batch path.

A second comparison combined the regular strip connector and contiguous indices in one append. All 16 captures matched. The warm medians were 2,694 ms for the control, 2,686 ms for the local sequential loop, and 2,689 ms for the fused connector and append loop. The fusion with a specialized three-index case took 2,693 ms. The ordering varied between first-load and second-load samples.

An isolated arm64 Node.js 25.8.0 test generated 65,536 batches of 16 short strips per sample. The three launch medians were 13.35–14.15 ms for the control, 10.78–11.15 ms for the specialized loop, and 10.76–10.87 ms for local cursors without unrolling. All output checksums matched. That gain was more pronounced in the isolated loop than in the browser replays. The production index format and generation paths were retained.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
