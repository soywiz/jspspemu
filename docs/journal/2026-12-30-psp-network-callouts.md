# Emulate network callouts used by Ad Hoc modules

## Problem

The main game executables miss imports loaded from disc at runtime. Scanning 52 locally available discs through the user-module loader found 19 missing `sceNet_lib` imports in the original Ad Hoc module of 16 titles. Ridge Racer imports callout initialization and cancellation there. Its original network module also exports the timer reset function.

## Change

Register all three functions under `sceNet_lib` and give loaded guest exports precedence. Initialization zeros the 36-byte guest record. Reset replaces the previous alarm, uses 10 ms ticks with a minimum of one, and records the callback and its argument. A user worker delivers callbacks outside the alarm interrupt. Stop can cancel already queued delivery. Closing `sceNet` cancels outstanding timers and releases the worker. The worker starts when the first timer is armed and uses the priority and stack size requested by `sceNetInit`.

The original PRX provided the record layout, delay range, cancellation and callback behavior that the reference inventory alone could not establish. The remaining 17 Ad Hoc imports and one WLAN control import are registered as unimplemented. The regenerated inventory contains 581 pending pairs including the two partial callout exports and zero missing registrations in its comparison scope.

## Verification

- The new regression failed on the three CPU backends before the exports existed. It now executes the handler as guest MIPS and checks the alarm UID, replacement, oversized delay, queued cancellation and termination. An initial run reached the handler with a truncated fixture address. Using explicit `lui` and `ori` instructions fixed the fixture.
- The European Ridge Racer disc supplied the native network exports and two original Ad Hoc import stubs. The HLE reset was invoked through a guest MIPS syscall stub. Twelve observations per backend matched across JavaScript JIT, the interpreter and Wasm, including record bounds, callback count and argument, flag transitions and cancellation on shutdown.
- Full-suite runs exposed a timing dependency in the existing Wasm interrupt-release test. The live display tick left both compiled handlers with a kernel budget of −21 cycles before the first manually injected VBlank. The fixture now stops the display timer before driving VBlank itself and still requires both handlers to execute in Wasm.
- The web build, 1,717 unit tests and 14 server checks passed after rebasing onto the browser idle catch-up change.
- The kernel alarm, pending alarm, cancellation, Ad Hoc termination and paired Matching PSP fixtures passed on all three CPU backends.
- The timer uses the emulator kernel clock and scheduler. The firmware's internal list links and physical dispatch timing remain unverified. The HLE worker uses the reset caller's global pointer for the callback. A full race with the original Ad Hoc module remains unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
