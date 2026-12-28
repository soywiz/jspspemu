# Suspend and resume PSP titles through the virtual power switch

## Change

Software suspend and a short press of the virtual power switch enter the same power worker. It waits for the user and kernel power locks, volatile RAM, and pending guest power callbacks. The worker dispatches the kernel suspend handlers, backs up the virtual eDRAM in volatile RAM, and stops guest dispatch and the system clock. The next switch press restores eDRAM, advances the RTC by the elapsed wall time, dispatches the resume notifications, and releases waiting guests after resume completes. [uOFW power switch worker](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c) · [uOFW GE eDRAM backup](https://github.com/uofw/uofw/blob/master/src/kd/ge/ge.c)

The firmware power exports share switch mode, request state, cancellation, and resume count across the user and driver libraries. Syscon reports the current switch level and delivers both edges through the registered GPIO callback. The player exposes the switch in the Games menu with the existing launch actions in their original order. Host power hooks remain live when an older save state is restored. [Syscon driver export table](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html)

The PSP-3008 capture shows the switch notification, suspension, resumption, and resume-complete flags. The longest RTC gap was 9,184 ms while the system timer's longest gap was 16 ms. VRAM and scratchpad survived, and the tested volatile block changed. Standby and cold boot, alarm wake, and the full kernel system-event veto and payload sequence remain pending. [PSPBench hardware capture](https://github.com/SandstoneDev/PSPBench/blob/main/results/memmap/memmap_log_psp3008_b4.txt)

## Verification

- Both guest fixtures originally failed on the missing `scePowerIsRequest` export. They now exercise the lock and volatile RAM gates, real callback and kernel handler dispatch, RTC and system-clock separation, eDRAM restoration, user wait completion, both Syscon edges, and cancellation of a pending hardware request. They also cover wake after overlapping switch and software requests.
- The new menu entry initially displaced a launch action in the static menu-order check. Placing the switch after those launch actions restored the existing order.
- An earlier full JIT run passed 806/808. Its paired PTP fixture combined one pair of segments. The same kind of mismatch reproduced on the preceding main bundle. The thread-termination fixture also exposed a scheduling regression in the first power implementation. It passed 16/20 focused runs compared with 20/20 on the baseline. Reusing the existing dispatch pause with independently owned pause tokens restored 20/20 on the revised bundle.
- The full JIT suite passed 808/808 on the published suspension code at `c8361d8f`. All six shards passed, including the thread-termination and paired PTP fixtures.
- Build, 1073 unit tests, and 12 server tests passed. Seven targeted PSP captures passed on each of the JIT, interpreter, and Wasm. Chromium rendered the bundled cube demo on the main thread, with a render worker, and with split CPU and GE workers. In each mode the frame stayed identical during suspension and changed again after wake.
- The pinned PPSSPP and Jpcsp comparison now has 424 reviewed pending pairs. It includes 396 unregistered reference candidates, 10 local placeholders, and 18 partial local implementations. The software suspend request remains partial pending the remaining firmware system events.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
