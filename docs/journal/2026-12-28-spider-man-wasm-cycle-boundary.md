# Reuse the compiled cycle check after linked Wasm dispatch

## Problem

Every linked Wasm dispatch that advanced the guest clock visited the slow cycle-boundary handler. In a Spider-Man 3 combat profile it accounted for 23 ms of exclusive CPU-worker samples. The JavaScript dynarec already guards the same handler for due timers, the host execution deadline and live FPU or VFPU hazards. An [earlier comparison](2026-12-28-spider-man-callback-scan.md) saw a small timing difference before the later changes to interrupt, memory and Wasm dispatch costs.

## Change

Use the existing compiled cycle check after publishing the Wasm block's register results and next PC. It still charges the guest clock for the same instruction count and takes the slow path for timers, host deadlines or hazards. The cache's entry budget and the interpreter's instruction checks use their existing paths.

## Verification

- The regression observed one boundary check on a timer-free return before the change and zero afterward. Then it schedules a timer for the final cycle of a two-cycle Wasm block. The test verifies one due check, a scheduler yield after the branch and its delay slot, and timer delivery when the scheduler runs.
- Chrome with WebGPU replayed vblanks 8818–8944 at 4× and xBRZ. The pinned control and modified worker used the published halfword emitter. Of 24 windows, 15 met the match criteria of 378 GE enqueues, 156 presentations including the lead-in, and matching final image bytes. First-load medians were 2,792 ms across three control windows and 2,790 ms across four modified windows. Reload medians were 2,540 and 2,521 ms across four windows each. The timing ranges overlap, and the change removes the unconditional check without a measured first-load penalty. The encounter remains below its original rate of about 2,102 ms for this interval.
- The web build, 1,069 unit cases and 12 serving cases passed. JavaScript dynarec, interpreter, and experimental Wasm each passed the 12 selected CPU, timer, scheduling and GE integration cases. The first Wasm suite run hit an intermittent idle-time assertion in a thread-polling test that uses host kernel entries. The repeated suite passed that test and the linked Wasm regression.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
