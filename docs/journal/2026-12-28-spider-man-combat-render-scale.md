# Compare render scale and texture filtering in Spider-Man 3 combat

## Investigation

The GE range and draw overhead prototypes left the combat scene below its original speed. A follow-up isolated render scale and texture filtering in the same Chromium worker build. The test kept the snapshot, inputs, CPU backend, and measured interval of 126 guest vblanks fixed. It read the actual render width from the WebGPU worker.

## Verification

Six alternating launches each ran one first load and one reload. A 4× first load without a texture filter and a native-resolution reload submitted fewer lists and presented fewer frames, so they were excluded. All ten remaining windows submitted 378 lists and presented 156 images, including the lead-in. Repeated captures matched within each setting.

| Render setting | First-load median | Reload median | Enqueue wait on reload |
| --- | ---: | ---: | ---: |
| 1920 × 1088 with xBRZ | 2,806 ms | 2,570 ms | 504 ms |
| 1920 × 1088 with texture filtering off | 2,928 ms | 2,562 ms | 498 ms |
| 480 × 272 with texture filtering off | 2,873 ms | 2,551 ms | 517 ms |

The 4× first load with filtering off and the native-resolution reload each have one matched sample. Disabling xBRZ at 4× changed the reload median by 8 ms. The matched native-resolution reload was 19 ms faster than the 4× xBRZ median. Each setting still exceeded the approximately 2.10 seconds expected at the original rate. The measurements point to shared CPU and GE work in this replay rather than output resolution as the next place to investigate. The game remains in the slow category.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
