# Report USB driver state, cancel waits, and honor host cable power

## Change

The PSP user and driver libraries now query the same started-driver set, cancel pending state waits with the USB cancellation result, and activate USB with optional charging. The firmware catalog lists the charging entry point starting with 2.80. The host can supply a virtual USB cable with or without power. A connected, powered cable can charge the virtual PSP-2000 when the guest requests charging and the bus is active. The AC line remains an independent input. [USB firmware catalog](https://pspdev.github.io/psplibdoc/modules/usb.prx_sceUsb.html) · [PSPSDK USB API](https://pspdev.github.io/pspsdk/pspusb_8h.html) · [Sony USB connection guide](https://manuals.playstation.net/document/en/psp/current/settings/usb.html)

## Verification

- Both guest-import tests failed on the missing driver-state and cancellation NIDs before the change. They pass on the JIT and interpreter. Cases cover the PSP-1000 and PSP-2000 model split, bus start and stop, unpowered and powered connections, activation without charging, cable disconnect, guest wait completion, and the USB cancellation status with remaining timeout.
- Build passed. Unit and server results were 1060/1060 and 12/12. The PSP captures `power/power`, `display/vblankphase`, `threads/callbacks/callbacks`, and `misc/sdkver` passed on both engines. The exact cable and cancellation behavior uses controlled guest fixtures.
- With the concurrent CPU changes from main, build, 1062 unit tests, and 12 server tests passed. The same captures passed on the JIT and interpreter. Wasm passed those four captures and `cpu/vfpu/minmax`.
- The charging export remains partial pending physical PSP comparison. The virtual cable represents connection and power state. Upstream USB data transfer is outside the verified behavior.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
