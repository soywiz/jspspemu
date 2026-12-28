# Measure cold CPU code generation after restoring MediEvil

## Investigation

The warmed Dan’s Crypt doorway replay on the browser WebAssembly backend is close to native pacing at 4×. The first replay after a fresh launch runs substantially slower. Used the same European game checkpoint and analogue input for 120 guest vblanks after each restore. The trace starts as soon as the restore control becomes available.

Three fresh launches took 3.08–3.19 s for the 120 vblanks, compared with 2.10–2.11 s when reloading the same checkpoint in the same worker. The cold runs generated 4,825–4,855 CPU regions. Already warmed runs generated 124–127.

| CPU worker phase | Cold | After warmup |
| --- | ---: | ---: |
| Decode guest instruction regions | 33–38 ms | 1.6–1.8 ms |
| Generate and construct JavaScript functions | 564–599 ms | 18–21 ms |
| Emit shared Wasm blocks | 216–227 ms | 1.5–1.6 ms |
| Synchronous GE commands | 298–318 ms | 279–289 ms |

JavaScript emission accounts for 187–205 ms of the combined function generation and construction time. The GE accounts for part of the warm deficit. Compilation and emission explain most of the additional cold time in this replay.

## Trials

- Tested omitting mnemonic comments and bypassing the control-flow restructuring pass for straight-line JavaScript regions. Three browser cold runs took 3.072–3.096 s against 3.083–3.096 s for controls. Warm ranges also overlapped. Reverted the trial.
- Counted exact guest instruction sequences on a separate cold replay. The 4,862 generated regions started at 4,862 distinct PCs. Only 303 regions repeated an instruction sequence seen at a different PC. A cache of whole regions keyed by PC or complete instruction sequence would have little reuse in this replay.
- Tested two bounded caches, one for decoded PC and instruction pairs and one for Wasm byte sequences for scalar memory accesses. The three cold runs took 3.056–3.080 s against 3.051–3.072 s for controls. Decoder timings overlapped and serializing the ready Wasm blocks still took a similar amount of time. Reverted both caches.

## Storage probe

Chrome cloned a compiled WebAssembly module in memory. IndexedDB rejected the same object with `DataCloneError`. Storing and retrieving the module's bytes succeeded, and instantiating the restored bytes returned the expected result. A disk-backed plan would need to retain binary modules and validate the captured guest instruction ranges before linking them into a new session.

## Gameplay check

The standard browser build restored slot 4 with the WebAssembly setting and the 2048 × 1088 framebuffer backing store. Walked through the crypt hallway and around the main hall and rune gate. In a separate warm movement check, the 24 samples of the rounded player readout spanned 58–61 FPS with a median of 60. The player showed no error dialog. Later levels and combat remain unverified, and the cold slowdown still applies to slot 4.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
