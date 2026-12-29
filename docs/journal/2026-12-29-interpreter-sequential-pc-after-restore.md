# Restore the interpreter's next PC when resuming compiled saves

## Problem

The Silent Hill street save loaded on Wasm but exited on the interpreter. Chrome reported an invalid instruction at `0x00010000`. The instruction trace showed consecutive zero words up to that address. The interpreter had followed an obsolete next PC restored at a sequential instruction boundary. Older compiled states can retain that value because generated code updates PC directly.

## Change

Normalize the next PC before entering either interpreter dispatch path. This reuses the Wasm dispatcher's existing `syncSequentialPC` operation. It preserves the pending next PC when resuming an actual branch delay slot. The save format stays compatible with existing checkpoints.

## Verification

The portable save-state regression records an obsolete next PC in a compiled checkpoint and opens the same slot through JavaScript dynarec, Wasm and the interpreter. Before the fix, the interpreter followed the stale address and produced `19` in place of `3`. The fixed test exercises both interpreter entry points and checks the expected register value.

Two Chromium runs with the fixed interpreter each advanced 12 guest vblanks after restoring the same street save, presented nine frames at 1×, and showed no error dialog. Each run took about 8.3 seconds. A longer probe hit its test timeout while the game was still running. This corrects the restore failure. The interpreter remains too slow for this scene.

- Unit suite 1,293/1,293 and isolated web server 12/12.
- PSP branch, delay-slot, exception-return, and executable-address fixtures 8/8 on each of Wasm and the interpreter.
- Production web build passed.

## Wasm cold-restore investigation

On the Silent Hill street checkpoint with 4× rendering, two alternating Chromium comparisons gave 165–183 ms for the longest initial interval using the current Wasm compiler queue. Limiting profile compilation to four concurrent requests raised it to 233–240 ms. With twelve requests it varied from 119 to 225 ms, overlapping the control. All runs used zero JavaScript dynarec regions and had no Wasm compilation failures.

Timing the Wasm dispatcher in two separate cold restores attributed 76–78 ms of the 178–182 ms second vblank to calls into the dispatcher. The same calls occupied about 11 ms in each warm reload. Cold region decoding consumed about 10 ms and synchronous GE waits took under 0.3 ms. Several entry addresses took over 1 ms on first execution and none reached that threshold in the warm reruns. This timing includes execution and any engine work inside the Wasm calls.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
