# Run PSP LED modes at guest VBlank

## Change

`sceLed_driver/0xEA24BE03` now drives the virtual PSP's Memory Stick and WLAN indicators. It applies the fixed and timer-based modes at guest VBlank and reads selective sequences from guest memory. Sequences can delay execution, jump to a saved address, and repeat nested command blocks. Invalid guest pointers and malformed sequences are bounded. The firmware catalog identifies `sceLed_driver` as the export library. Jpcsp lists the operation under its Java class name. [PSP firmware export catalog](https://pspdev.github.io/psplibdoc/modules/led.prx_sceLed_driver.html) · [uOFW LED driver](https://github.com/uofw/uofw/blob/master/src/kd/led/led.c)

## Verification

- Both guest-import tests initially failed with a missing NID. They now check input errors and watch actual emulated VBlank events drive a constant indicator, a finite blink, a repeated sequence, and a delayed saved-address loop. The guest fixture observes the virtual indicator mask. Physical LED output remains unverified.
- The build passed after replacing `Array.at`, which the project's ES2019 library rejects, with indexed access. The two suites passed 1045/1045 and 12/12. `display/vblankmulti`, `display/vblankphase`, and `display/waitcontext` passed in the JavaScript JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
