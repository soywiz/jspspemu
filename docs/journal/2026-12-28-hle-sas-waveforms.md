# Mix SAS pulse and triangle waveform voices

## Change

`sceSasCore/0xD5EBBBCD` configures a pulse oscillator with the SDK's duty percentage. `sceSasCore/0xA232CBE6` configures a triangle oscillator. Both use the guest pitch as frequency in hertz and run through the SAS voice envelope, mixer, and volume controls. The mixer retains phase across grains and pauses and resets it at key-on. The SDK describes the triangle control incompletely. The emulator treats it as the peak position in the cycle. PPSSPP and Jpcsp leave these waveform sources inert. [PSPSDK SAS library](https://pspdev.github.io/pspsdk/group__SAS.html) · [PSP firmware exports](https://pspdev.github.io/psplibdoc/modules/sc_sascore.prx_sceSasCore.html)

## Verification

- Both guest-import fixtures failed on the missing pulse export before the change. They pass on the JIT and interpreter and assert PCM samples for both shapes, quarter-cycle triangle positions, pitch, pulse duty, attenuation, pause, release, invalid arguments, and byte-identical continuation after save-state restore.
- Build passed. Unit and server results were 1058/1058 and 12/12. The six PSP SAS captures `sascore`, `pcm`, `noise`, `pitch`, `keyon`, and `outputmode` passed on both engines. These cover the existing mixer paths. The two generated waveforms use controlled guest fixtures.
- Both exports remain partial in the inventory. Hardware verification is still needed for phase, amplitude, configuration errors, the triangle argument, and processing time.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
