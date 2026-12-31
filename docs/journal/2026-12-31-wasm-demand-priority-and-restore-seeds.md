# Measure Wasm demand priority and seed entries during restore

## Reproduction

Reopened the European MediEvil Crypt checkpoint at guest VBlank 44,900 in fresh headless WebKit contexts. Each pass advanced 140 VBlanks with the same input at 4× Apple WebGPU, native textures, separate GE and CPU workers and the dedicated Wasm compiler worker. Each context replayed the checkpoint again after warming. The file predates portable compilation hints. The player loaded it through the current GE cache migration.

## Demand queue

A trace of the existing dispatcher measured up to 18 in-flight demand requests before the first VBlank. Two prototypes admitted up to four requests. One held requests in arrival order. The other moved regions that the interpreter repeatedly entered ahead of regions with fewer visits. A separate trial changed the latter limit to two or six.

| Trial | First VBlank interval | First two VBlanks combined |
| --- | ---: | ---: |
| Unmodified, two launches | 147–151 ms | 190–193 ms |
| Four in flight, ordered by visits, two launches | 141–145 ms | 190–192 ms |
| Four in flight, arrival order | 158 ms | 209 ms |
| Two in flight, ordered by visits | 136 ms | 186 ms |
| Six in flight, ordered by visits | 147 ms | 190 ms |

The paired four-request trace reduced the observed peak from 18 to four and median post-to-receive latency from 10.60 to 8.87 ms. It increased the interpreted instructions before the first VBlank from 574,539 to 645,241 and the traced interval from 179 to 190 ms. Both traced builds posted 80 demand requests in that window. The uninstrumented full-window rates stayed near 55.5–55.7 FPS, and the warm repeats reached about 59 FPS. Earlier replies for selected blocks did not translate into a repeatable reduction in time to the second rendered frame.

## Restore seeds

A separate prototype began compiling from the restored guest threads' program counters and return addresses. It added nearby direct destinations found by the existing region scanner with a 48-region cap. The trace found 32 regions and submitted them 12 ms before guest playback. Preparing and submitting them took about 1 ms. The two uninstrumented candidate launches measured 149–153 ms before the first VBlank against 149 ms in both neighbouring controls. State load took 87 ms in both candidates and 84–85 ms in the controls. Warm throughput stayed near 59 FPS.

Every replay presented 138 images and recorded zero JavaScript dynarec compilations and zero Wasm failures. Both prototypes remain outside production. They cover one scene on desktop WebKit. Later areas and installed Safari remain unverified for these trials.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
