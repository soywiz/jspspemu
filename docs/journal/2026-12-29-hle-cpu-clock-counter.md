# Expose the main PSP CPU clock counter

## Problem

`InterruptManagerForKernel` lacked the current, wide, and sampled CPU counter imports. Guest code that read COP0 directly received a static per-thread value. The 6.60 firmware reads Count for the current counter, uses the half-wrap Compare interrupts to maintain the high and cached low words, and returns both words in the wide import. [uOFW counter imports](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [uOFW rollover handler](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/start.S) · [Firmware NID catalog](https://pspdev.github.io/psplibdoc/modules/interruptman.prx_InterruptManagerForKernel.html)

## Change

The emulated main-core Count and Compare registers share the kernel clock across guest threads. Frequency changes establish a new cycle reference without changing accumulated Count. The three 6.60 imports and the earlier wide alias read the same counter. Compare crossings advance the wide epoch and update the sampled low word. The counter and its references are included in stored kernel state.

The JavaScript dynarec accounts for elapsed instructions before reading or writing Count or Compare, including an access in a delay slot. Wasm leaves the time-sensitive transfer to the interpreter. The initial frequency probe assumed 111 MHz exactly and failed against the device divider implemented by `scePower`. The regression uses the guest-reported fractional CPU frequency to determine the elapsed tick range.

The counter uses the MIPS32 4K convention of one Count increment per two CPU cycles. Physical Allegrex count rate, halted-core behavior, and interrupt latency require physical verification. The HLE accounts for Compare crossings on observation, so delivery of a hardware Compare interrupt and its cause bits remain open. [MIPS32 4K processor reference](https://www.ecb.torontomu.ca/~courses/ee8205/Data-Sheets/sopc/MD00016-2B-4K.pdf)

## Verification

- The new regression initially failed on the missing cached counter import. It now verifies agreement across threads, spacing between COP0 reads, access in a branch slot, frequency changes, both Compare crossings and the returned high and sampled low words on all three backends.
- A MIPS ELF using actual import tables passed in Node headless mode on JavaScript dynarec, interpreter, and Wasm. A portable state probe also verified the counter phase, frequency, wrap epoch and cached sample after restoring on each backend.
- The production build, 1,349 unit cases, and 12 serving checks passed. Twelve captured PSP fixtures passed per backend, covering CPU and branch behavior, COP0 `ERET`, interrupt dispatch, clock-frequency settings, alarms and virtual timers.
- The audit of the pinned references reports 443 pending pairs, of which 323 are unregistered, 117 have partial local behavior, and three are local placeholders. The three 6.60 exports enter the pending list with their timing limits. The earlier wide import is recorded as an alias.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
