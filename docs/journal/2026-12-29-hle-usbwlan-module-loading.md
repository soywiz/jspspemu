# Preserve USB/WLAN user level and load wrapped user modules

## Investigation

The exact European Twisted Metal: Head-On share is a `WG` PBP whose executable wrapper declares USB/WLAN privilege. The embedded ELF declares standard user mode. PPSSPP Headless and the normal JSPspEmu receiver both exit after the guest tries to enumerate `disc0:/PSP_GAME/USRDIR/`. With an empty diagnostic directory, the guest read the directory and still exited. With the local source disc mounted, the share made the same 639 `sceIoDread` calls as the retail boot and exited before loading its modules. The retail disc boot continued to normal file reads and module loads. [PSP executable category descriptions](https://uofw.github.io/upspd/docs/hardware/psp_doc.pdf#page=212)

A startup trace found an argument parser that expects three entries. It parses the second as six hexadecimal MAC bytes and copies the third as a string. Supplying a local test MAC and a label through the existing USB/WLAN buffer launcher reached hardware initialization without a disc. This was a diagnostic launch. The receiver still needs to supply the firmware argument values through its normal path.

## Change

The startup loader keeps the wrapper's module attributes alongside the decoded executable. A USB/WLAN boot with the corresponding module type starts at user level 5, and its guest-created threads inherit that level. The USB/WLAN buffer syscall now routes wrapped user modules through the same executable decoder as the file loader and keeps its user-module checks. Plain buffers still use the existing synchronous path. [PPSSPP buffer loader](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp#L4591) · [Jpcsp buffer loader](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ModuleMgrForUser.java#L811) · [uOFW user-level check](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/modulemgr/loadModule.c#L711)

## Verification

- The boot regression first got level 4 for the shared program. The fixed path reports level 5 in both startup and child threads on JavaScript dynarec, interpreter, and Wasm. A file launch of the same PBP still reports level 4.
- The wrapped user module fixture failed to register through `sceKernelLoadModuleBufferUsbWlan` before the fix. Its real guest import now returns a module ID for `PUZZLEBOBBLE`. The existing guest checks still cover plain buffers, interrupt context, range errors, and kernel ELF rejection.
- The diagnostic Twisted Metal payload loaded `sceATRAC3plus_Library` on all three engines. Its embedded `sceAudiocodec_Driver`, `sceSAScore`, and `sceNetIfhandle_Service` buffers returned `0x80020148`. The PSP's USB/WLAN policy for those kernel modules remains open. No completed shared match was observed.
- The European Bomberman share was discovered without a code in two Chromium players on Wasm. Both displayed transfer progress, the 7,937,696-byte PBP booted with API type `0x130`, and the two players joined the same shared battle lobby.
- The build passed, along with 1,500 unit checks, 14 local server checks, and 10 captured PSP loader, thread, and utility cases on each of the three engines. After rebasing onto `ca9695d6`, the build, the full unit suite, and four Wasm loader and thread captures passed again. The audit now records 530 pending pairs across 102 libraries because it explicitly tracks the remaining user-level and buffer-loader behavior for two existing exports.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
