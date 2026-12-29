# Measure grouped GE texture register updates in Driver 76

The [opcode trace](2026-12-29-driver-76-webgpu-batches.md) found about 681,000 executions each of several texture registers in the warm route. A follow-up sampled every 128th `TEXADDR0`, `TMODE` and `CLUTADDR`. The sequences began in main RAM. `TEXADDR0` was followed by the base mip width and size, optional mip size, address and width triplets, and then `TFLUSH`. The palette sequence used `CLUTADDR`, `CLUTADDRUPPER` and `CMODE` before `CLOAD`.

Two GE worker prototypes recognized these sequences. Both stopped lookahead at the current stall or command budget. They finished a pending batch before changing a texture register and dispatched `CLOAD`, `TFLUSH` and sublist returns through the existing handlers. The mip prototype processed 3.81–3.83 million following register writes within groups in warm runs. Adding the palette registers raised the count to 5.17–5.19 million. Jpcsp similarly recognizes redundant pure state commands, while PPSSPP treats texture flushes separately from register restoration. [Jpcsp GE dispatch](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1514) · [PPSSPP GE context](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUCommon.cpp#L919)

In alternating Chrome replays of slot 4 at 4× with xBRZ and turbo, warm controls took 5.348–5.385 s. The mip prototype took 5.354–5.505 s, and the variant including palette registers took 5.439–5.440 s. Each run presented 297 frames at the same guest vblanks and generated zero JavaScript regions. The dispatch savings did not improve throughput, so the prototypes stayed out of the renderer. Driver 76 remains in the slow category.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
