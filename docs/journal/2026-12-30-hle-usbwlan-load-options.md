# Validate PSP module load options and trace Bomberman Land sharing

## Bomberman Land receiver

The European game opens **Uso compartido → Juego Combate** with a 100-byte mode 2 memory request. Two Chromium players using Wasm, WebGPU, a local signaling relay and WebRTC discovered the offer without a code. The receiver listed the payload's **Battle Game** title, and the sender reached 100% after transferring the 5,703,104-byte PBP. The received executable loaded with boot type `0x130` and then stayed on a black screen.

A trace inside the receiving worker located a 6,864-byte `~SCE`-wrapped `sceSAScore` module passed to `sceKernelLoadModuleBufferUsbWlan` with a null option pointer. The loader returned `0x80020148` for the kernel module. uOFW shows that the PSP can use an installed firmware module for recognized images at this call site. The match for this particular image and the resident module lifecycle still need verification. PPSSPP has a fallback success result for some rejected modules. Jpcsp routes the buffer through its general loader. [uOFW USB/WLAN loader](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/loadModule.c#L711) · [uOFW override rules](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/override.c#L227) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp#L4591) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ModuleMgrForUser.java#L811)

## Loader correction

The PSP checks the size word of a supplied `SceKernelLMOption` when the caller uses SDK `0x02080000` or later. JSPspEmu previously checked the buffer range and then read its position field even when the size word was wrong. The file, descriptor and buffer loaders now share the size validation with the loader that uses a caller-owned memory block. Older SDKs still accept the legacy size word, and a null option pointer remains valid. The Bomberman Land receiver's kernel-module load remains pending because its request supplied no options. [uOFW option validation](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/loadModuleChecks_inline.h#L46)

## Verification

- The guest regression failed on the old loader because SDK 2.80 accepted the short option and registered a new module. The updated JIT, interpreter and Wasm runs accept the legacy option on SDK 2.07, reject it with `0x800201BC` on SDK 2.80, and load and unload the PRX with the correct option.
- A separate MIPS ELF opened in the normal headless entry point passed the same sequence on all three engines using the `startoptions` PSP autotest child PRX.
- After updating to `00b8deb8`, the PSP captures for LoadExec, module start options, concurrent module loads, module queries and paired Ad Hoc passed on JIT, interpreter and Wasm. The production build, 1,542 unit tests and 14 local server tests passed. The headless ELF passed again on all three engines.
- The reference audit retains 542 pending pairs, including the USB/WLAN module loader and the remaining Game Sharing behavior. The updated ledger distinguishes the observed transfer from the pending receiver boot.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
