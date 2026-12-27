# ISO volume descriptor ioctl

## Problem

Def Jam: Fight for NY: The Takeover presented black scanouts during startup. The trace showed an asynchronous `0x01020001` request on `disc0:/UMD_DATA.BIN`. The ISO file entry did not support the command.

## Change

The ISO loader retains the primary volume descriptor it already read at mount time. An open ISO file can copy that descriptor into guest memory through either ioctl entry point. Empty or undersized output buffers return an invalid-argument error, and the file position stays intact. PPSSPP handles this command as a copy of sector 16 on an ISO file handle. [PPSSPP ISO filesystem](https://github.com/hrydgard/ppsspp/blob/master/Core/FileSystems/ISOFileSystem.cpp) · [PPSSPP Def Jam report](https://github.com/hrydgard/ppsspp/issues/22998)

## Verification

The regression test failed with an unsupported-command error before the change. It now checks both entry points, the full 2,048-byte output, adjacent memory, and the unchanged file position. The build, 681 unit tests, and 12 local server tests passed. Chromium confirmed that Def Jam received a successful ioctl result for the full descriptor buffer. The game's scanout remained black with the fix, so the startup failure still needs investigation.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
