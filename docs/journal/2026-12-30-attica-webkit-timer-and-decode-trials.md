# Test timer wake and interpreter decode caching in Attica

## Investigation

Used the Attica combat checkpoint in headless WebKit with dedicated Wasm, native rendering and post-processing disabled. The kernel clock still dispatched the scheduled guest deadlines. The first prototype changed the host timer wake lead. The second cached the interpreter handler in a direct-mapped table indexed by guest PC, with a guest instruction word check on each hit. The latter targets the first frame while the compiler worker prepares Wasm.

## Preliminary timer comparison

The 600-vblank controls with a 0.75 ms lead recorded 53.12 and 55.33 FPS in their repeated runs. A 2 ms lead reached 58.85 FPS and 3.75 ms reached 55.95 FPS. The 2 ms trial had a 397 ms initial gap, compared with 356–381 ms in the controls. The 3.75 ms trial had a 348 ms initial gap and a 21.68 ms p95 on repeat.

## Alternating comparison

| Variant | First restore, longest vblank interval | Repeated 480-vblank replay |
| --- | ---: | ---: |
| Existing renderer and scheduler | 352–367 ms | 52.68–53.83 FPS |
| 2 ms host timer lead | 362–402 ms | 53.16–55.17 FPS |
| Interpreter handler cache | 313–352 ms | 43.83–54.95 FPS |

The longer timer lead gave comparable throughput after repetition and slightly longer cold gaps. The interpreter cache reduced one cold gap and the other run reached the control range. Its warm runs varied widely. The results leave both variants outside production.

## Verification

The test variants ran in scratch bundles. The sampled replays reported zero Wasm failures or JavaScript dynarec compilations. Sustained 60 FPS remains open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
