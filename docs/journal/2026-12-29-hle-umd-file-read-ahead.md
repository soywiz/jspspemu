# Honor UMD file read-ahead requests

## Problem

The UMD file driver rejected ioctl `0x0101000A`. PPSSPP reports calls on raw LBN files in Ys: The Oath in Felghana and Trails titles. Jpcsp identifies the command from a Trails in the Sky SC trace and reads a four-byte length. Its handler leaves the requested data unread. [PPSSPP game reports](https://github.com/hrydgard/ppsspp/issues/22998) · [Jpcsp file driver](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L2543-L2556)

## Change

The ioctl queues a read from the open ISO file's byte cursor, bounded by the file end and a 128 KiB emulator limit. It works for named files and `sce_lbn` slices. Each mounted image holds one speculative range in host memory. A later guest read covered by that range shares the pending I/O or copies the finished data. A failed or short speculative transfer falls back to the ordinary demand read. The guest cursor moves only when the guest reads or seeks. The kernel's asynchronous ioctl completes once the request is queued.

## Verification

- The three new guest regressions failed on the previous revision because the file command was unsupported. All 28 ISO cases now pass. The new tests cover both ioctl entry points, invalid argument lengths, an oversized request, EOF, cursor preservation, duplicate requests, the reused data and recovery from a simulated media read error.
- A synthetic ISO boots a MIPS ELF through the normal Node CLI. It reported failure on the previous revision and verified both ioctl forms, the returned bytes and the cursor on dynarec, interpreter and Wasm.
- The production build, 1,444 unit tests and 14 serving checks passed. The captured `io/iodrv/iodrv`, `io/async/async`, `io/file/file`, `io/fatmsdevctl/fatmsdevctl`, `video/mpeg/basic` and `video/mp4/avchold` cases passed on all three engines. Those captures exercise adjacent I/O and playback behavior.
- The available European Trails in the Sky image booted during a headless trace. The observed launch did not reach a call to this command. Physical PSP limits and in-game loading improvements remain unverified. The pinned audit remains at 515 pending library/NID pairs because the command uses the existing `sceIoIoctl` and `sceIoIoctlAsync` exports.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
