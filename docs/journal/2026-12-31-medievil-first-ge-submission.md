# Profile the first GE submission after restoring MediEvil

## Reproduction

Replayed 120 VBlanks from a local Dan's Crypt state at VBlank 45,020 with three fixed analog inputs. Used Playwright WebKit on macOS, 4× rendering, xBRZ, explicit Wasm, separate CPU and GE workers, and a recent-code resume profile. Each cold run used a new browser process cloned from the same temporary profile. Warm runs restored the same state again in the existing browser process. The VBlank intervals exclude the state file load.

## Findings

The first GE submission had 1,225 source batches and entered the draw preparation routine 768 times after grouping. It encoded 605 draws. The draw loop took about 68 ms cold and 8 ms on the repeat restore. Texture decode and upload accounted for 10–14 ms in the cold controls. The measured xBRZ host preparation was about 1–1.5 ms, including cache hits. The draw-loop measurements include the work of any intervening submissions. They do not measure texture filtering on the GPU. The repeated route presented 119 frames at 59.4 FPS and had a 20 ms maximum VBlank interval.

The asynchronous `PSP GE lit mesh` pipeline took 41–47 ms in three controls and overlapped the draw loop and submission. A first comparison still served the original GPU worker under each variant URL. The pipeline label exposed the mistake. After correcting the response routing, the GPU worker recorded its active variant, and the lit pipeline disappeared from the relevant trace when disabled.

| Renderer variant | Longest cold VBlank interval |
| --- | ---: |
| Control for optional pipeline tests | 109–121 ms |
| Lit mesh specialization disabled | 108–126 ms |
| Occlusion specialization disabled | 112–116 ms |
| Both specializations disabled | 116–122 ms |
| Native textures, paired with 111–115 ms xBRZ controls | 104–110 ms |
| First long submission split after 300 source batches | 108–110 ms |
| First long submission split after 550 source batches | 112 ms |
| Control for submission splits | 110–125 ms |

The split prototypes increased the number of queue submissions inside the measured loop from two to six and four respectively. Draw-loop times overlapped the controls and 120-VBlank throughput remained around 57 FPS. The native texture comparison changed visual filtering for diagnosis and was not a candidate fix.

The indexed 8-bit palette table changed the first use of 141,568 decoded texels. Its longest interval was 111 ms in both runs, compared with 112–116 ms in the adjacent controls. Warm rates were 59.37–59.38 FPS with the prototype and 59.4 FPS in the controls. Packed RGB5551 expansion reached 114–121 ms in three trials against 115–125 ms in paired controls. The native texture being decoded in that format had 65,536 texels. Neither decoder trial established a repeatable overall gain.

The compiler request trace counted guest entry PCs in speculative and demand batches. In two restores with the saved profile, prefetch requested 5,499 entries and issued its last request about 70 ms before the replay clock started. During the first 120 ms of guest replay, demand requested 6,272–6,305 entries. Those demand requests covered entry PCs outside the outstanding speculative work.

## Verification

All replays presented 119 frames and recorded zero JavaScript dynarec compilations and zero Wasm failures. The prototypes ran only in the temporary local harness. These timings describe one scene in Playwright WebKit. Neither installed Safari nor later combat scenes were measured in this step.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
