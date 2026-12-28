# Measure reusing decoded instructions during cold Wasm execution

## Investigation

The CPU analyzes guest instructions when it discovers a Wasm region. The compiler worker currently decodes the captured words again, and the interpreter decodes live words while the region is pending. Tested giving the worker instruction identifiers from the original analysis. A second worker variant also reused the instruction objects it reconstructs before emitting Wasm. The code snapshots and reservation checks remained in the compilation path.

Two interpreter variants fetched the current guest word before using an instruction identifier. They used the regular decoder when that word differed from the captured word. One called the associated interpreter handler and the other dispatched through a switch over the instruction identifiers. Each variant maintained the existing cycle checks and guest instruction semantics.

## Verification

- In Node, one million executions of an ADDIU loop took a median of 44.3 ms in the control, 62.1 ms with cached handlers and 54.7 ms with the cached switch. The VSIN loop took 79.1, 87.6 and 83.6 ms, respectively. All produced the same register values. The copied instruction word and handler lookup did not pay for themselves in either loop.
- In a separate Node compilation test, both transfer variants generated the same 9,216 entry addresses as the control. Median synchronous work fell from 111.3 ms to 108.9 ms with instruction identifiers and 108.8 ms with pooled objects. Total times were 128.4, 125.1 and 127.0 ms. This test ran the compiler in process and excluded worker transport.
- Alternated Chrome launches from Dan's Crypt and the Graveyard at 4× with WebGPU and xBRZ textures. Restored at boot vblank 150 and measured 120 vblanks after restore. Each replay presented 118 frames with zero generated JavaScript regions and no runtime dialog.

| Scene and trial | Cold window after the first resumed vblank | Longest cold interval |
| --- | ---: | ---: |
| Dan's Crypt, control | 2.177–2.204 s | 120 ms |
| Dan's Crypt, instruction identifiers | 2.178–2.203 s | 120–121 ms |
| Dan's Crypt, identifiers and pooled objects | 2.190 s | 122 ms |
| Dan's Crypt, identifiers and cached interpreter handlers | 2.188 s | 117 ms |
| Graveyard, control | 2.246–2.274 s | 224–250 ms |
| Graveyard, instruction identifiers | 2.247–2.256 s | 226–232 ms |
| Graveyard, identifiers and pooled objects | 2.246 s | 225 ms |
| Graveyard, identifiers and cached interpreter handlers | 2.255 s | 230 ms |

The cold Graveyard's cumulative compiler request time dropped from about 4.65 s to 4.28 s with pooled objects. Requests overlap, so that total can exceed replay elapsed time. The replay itself took 2.246 s in both builds. Load time to the first resumed vblank also overlapped in the repeated comparison. The compiler and interpreter retain their existing paths.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
