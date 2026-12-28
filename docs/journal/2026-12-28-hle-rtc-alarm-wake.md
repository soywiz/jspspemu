# Wake a suspended PSP on its RTC alarm

## Change

The RTC alarm can wake a sleeping title without advancing the PSP system clock during sleep. The host timer follows the stored RTC deadline. On wake the emulator applies the elapsed wall time and updates the guest alarm state and registered callback. The host cancels that timer on a manual wake or when the title closes. [PSP RTC alarm documentation](https://docs.rs/pspsdk/latest/src/pspsdk/sys/time.rs.html)

The user and firmware driver exports register and unregister the alarm callback UID. The RTC service accepts one callback and reports the Syscon alarm state through ThreadMan. Standby wake and the programmable Syscon wakeup-condition mask remain pending. [uOFW RTC implementation](https://github.com/uofw/uofw/blob/master/src/kd/rtc/rtc.c)

## Verification

- Both guest fixtures originally stopped at the missing `sceRtcRegisterCallback` export. The final fixtures register a callback, write a guest RTC alarm, suspend through the power import, and observe a wake without a switch press. They verify the RTC callback count and argument, unchanged system timer during sleep, resume count, duplicate registration, and unregister behavior.
- Build, 1075 unit tests, and 12 server tests passed. `rtc/rtc`, `rtc/convert`, `power/power`, `display/vblankphase`, and `threads/callbacks/callbacks` passed on the JIT, interpreter, and Wasm. The dedicated guest fixture tests automatic wake. The existing PSP captures cover RTC, power, and callback behavior around that path.
- The pinned reference comparison still has 424 reviewed pending pairs. The RTC callback exports now execute verified guest behavior. The reference tables previously marked them unimplemented or listed null handlers, so they do not increase the candidate registration count.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
