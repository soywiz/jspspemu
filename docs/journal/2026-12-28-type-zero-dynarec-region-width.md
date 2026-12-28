# Measure Type-0 cold dynarec region size

## Problem

The Type-0 disc 1 boss encounter still runs below the original speed during the first seconds after restoring slot 2 on a fresh CPU worker. The emulator spends about 800 ms building JavaScript regions and preparing linked WebAssembly blocks across the checkpoint. The CPU also spends about 210–235 ms in synchronous GE waits on a cold replay and 150–175 ms when warm. These intervals include host scheduling and can overlap activity on the graphics worker.

## Investigation

The comparison ran in Chrome at 4× with xBRZ. It used the restored slot 2 on separate workers and timed guest vblanks 35319–35575 from inside the CPU worker. It repeated each variant on a warm worker and retained the slot contents.

- The 128-instruction limit compiled about 5,950 regions and had a 5.53 s cold median across four runs. A cap of 64 compiled about 7,000 regions and had a 5.50 s cold median. The timed compilation work decreased by about 35 ms with the smaller cap.
- At 32 instructions, the two runs compiled about 9,150 regions. Compilation time decreased further, but the elapsed ranges overlapped and warm performance remained similar. A cap of 24 generated about 10,500 regions and made the warm runs slower.
- A cap of 48 was slower in both cold samples. A cap of 96 fell within the current run-to-run variation and a cap of 192 made cold compilation and elapsed time worse. The general limit stays at 128 because these measurements cover one game and the alternatives have no substantial, repeatable advantage in total elapsed time.
- In a separate comparison, batching linked WebAssembly blocks at 64 entries or 8 ms gave cold runs of 5.60–5.62 s. Batching at 32 entries or 2 ms gave 5.55–5.67 s. The existing limit of 128 entries or 32 ms gave 5.52–5.61 s in the same comparison. Warm measurements overlapped as well. The production batch size and timer stay in place.
- A browser-only trial used a precompiled JavaScript closure for the `JR` and `SYSCALL` pair. Only 16 of approximately 5,950 regions compiled in each cold replay matched that pair. The trial's cold range of 5.50–5.59 s overlapped the control. This optimization was discarded separately from the branch target correctness fix.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
