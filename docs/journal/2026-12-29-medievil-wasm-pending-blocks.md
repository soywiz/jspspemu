# Locate the interpreted work during MediEvil's cold restore

## Verification

Replayed Dan's Crypt and the Graveyard with the same 4× WebGPU setup and 120-vblank inputs as the [camera retest](2026-12-28-medievil-extended-camera-replay.md). A separate diagnostic build sampled one in 64 interpreted instructions in the first 12 resumed vblanks. It classified each sample by the status of the block entry at the start of the dispatch. The instrumentation adds execution overhead, so these runs establish where the interpreter ran.

| Checkpoint | Interpreted instructions over 120 vblanks | Early samples | Samples with a pending block |
| --- | ---: | ---: | ---: |
| Crypt, cold | 758,873 | 10,025 | 10,018 |
| Graveyard, cold | 1,013,849 | 15,728 | 15,725 |
| Crypt, warm | 3,729 | 5 | 0 |
| Graveyard, warm | 2,492 | 6 | 2 |

The sampled cold instructions were mainly integer arithmetic, word loads and stores, and VFPU loads. The block compiler already supports those operations. Both scenes generated zero JavaScript regions. An earlier diagnostic checked the table at each sampled instruction address. This classified block interiors as missing entries, so the final measurement used the dispatch entry address instead.

## Synchronous priority trial

Tested compiling a single pending entry on the CPU worker after it had been revisited 16 or 48 times. The probe limited how often it could compile and left its existing asynchronous worker active. Each timed run presented 118 frames with no generated JavaScript regions.

| Checkpoint and trial | Cold window | Longest cold interval | Synchronous blocks |
| --- | ---: | ---: | ---: |
| Graveyard, controls | 2.231–2.243 s | 221–222 ms | 0 |
| Graveyard, 16 visits | 2.278 s | 255 ms | 148 |
| Graveyard, 48 visits | 2.255 s | 238 ms | 52 |
| Crypt, controls | 2.169–2.175 s | 116 ms | 0 |
| Crypt, 16 visits | 2.182 s | 123 ms | 171 |
| Crypt, 48 visits | 2.178 s | 120 ms | 57 |

The probe spent 12–28 ms compiling these entries on the CPU worker, and the cold runs sent more requests to the asynchronous worker. The extra synchronous work increased the initial stall, so the prototype was discarded.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
