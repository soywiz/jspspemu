# Restore pending UMD waits from older portable states

## Problem

Portable saves from before the MediaMan event flag change reference the UMD module's original wait queue, including its entries and paused set. The new launch creates a ThreadMan event flag and no longer populated those references. Restoring even an empty older queue could fail before the scheduler resumed.

## Change

Keep the original queue allocated at launch so older states can resolve and populate it. A restored UMD wait can still complete on a drive status change or cancellation. New UMD waits join the ThreadMan event flag.

## Verification

- An isolated archive of `1ece960a` encoded a portable state with a MIPS guest blocked in `sceUmdWaitDriveStat`. The decoder from `26e91a74` rejected it at the missing queue reference. The corrected decoder restored the wait, and a guest MediaMan status update released the restored thread with result zero.
- The unit regression checks the queue entry reference used by older saves. The production build, 1,169 unit checks and 12 serving checks passed with the concurrent Wasm compiler update. Ten captured PSP UMD and ThreadMan cases and both headless MIPS ELF probes passed on JavaScript JIT, interpreter and Wasm. The state from `1ece960a` also restored and released its waiter on the combined build.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
