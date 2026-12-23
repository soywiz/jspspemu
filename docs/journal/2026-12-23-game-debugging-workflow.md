# Debugging PSP games in JSPspEmu

## Problem

A black screen can come from a stuck thread, a failed import, a late video frame, a missing draw or a stale display buffer. The most useful trace identifies **the last operation that made progress and the first one that did not**. This is the workflow used across the compatibility investigations, with a reproducible example from Dante's Inferno (Spain, ULES01388).

| Observation | First measurement | Next question |
| --- | --- | --- |
| No first frame | Thread PCs, run time, waits and VBlanks over several samples | Which branch repeats, or what event would wake the blocked thread? |
| FPS counter moves but the picture is frozen | List progress, draws, display addresses and pixel hashes | Are we resubmitting an old surface? |
| One layer is missing | First draw producing that layer, then the draw consuming it | Is the source already wrong, or is a test or blend rejecting it? |
| Low speed, high speed or choppy sound | Guest time per wall second, presentations, CPU profile and GE waits | Which stage cannot keep up, or which one bypasses pacing? |
| Bad state after a reload | Compare cold boot, same-session rewind and a new process reading the slot | Which live binding, timer, file, callback or GPU resource differs? |
| Input or save fails only on one device | Raw event, PSP value, VFS operation and storage completion | At which boundary does the expected value disappear? |

## 1. Make the failure repeatable

- Record commit, game ID, region, revision, language, route through the menus, input and expected milestone. Save the settings that change the path, including CPU backend, workers, fast or accurate, render scale, texture filter and fast-forward. Check the browser actually loaded the intended bundle and that `crossOriginIsolated` and the expected workers are present. See [isolation headers](2026-12-19-player-isolation-headers.md).
- Start with a clean profile or an explicit Memory Stick fixture. Also try a populated card. Keep in-game SAVEDATA distinct from emulator SAVESTATES. Test each format through the loader that failed, including [remote range reads](2026-12-21-disc-url-streaming.md).
- Reproduce once from boot. Save near the boundary and verify F3 from a fresh page. For Dante, select the Spanish disc, start a new game on Fanático, wait through the first movie, then save at the combat tutorial. The post-movie slot is useful for graphics and speed. It bypasses the boot code, so a boot fix requires another clean launch.
- Confirm actual gameplay with an input and a visible consequence. Check the next transition too. [Tekken's full round](2026-12-19-tekken-arcade-round-timing.md) exposed costs that a warm short sample missed. [Contagion](2026-12-22-contagion-combat-readback.md) slowed down during combat outside the first room.
- Keep retail discs, memory dumps, states, credentials and browser profiles outside version control. Use a small redistributable fixture or a synthetic test for the permanent regression.

## 2. Inspect a running game without changing the shipped player

Run `npm run build` and `npm run serve`. Use the printed origin. The examples below are bodies of Playwright `async page => { … }` callbacks in the **same isolated local test page**. Supply `discPath` from the test harness and adjust the origin. Run setup once, before choosing a game. Unregistering the worker is only for the disposable test origin. A fresh Playwright context with service workers blocked is another option.

```js
const root = 'http://localhost:8001/'
await page.goto(root)
await page.evaluate(async () => {
    for (const sw of await navigator.serviceWorker.getRegistrations()) await sw.unregister()
})
await page.goto(root)
await page.route('**/*worker.js*', async route => {
    const response = await route.fetch()
    const body = (await response.text())
        .replace('runtime = new WorkerRuntime(request)',
                 'runtime = self.ec = new WorkerRuntime(request)')
        .replaceAll('driver = await WebGpuPspDrawDriver.create(',
                    'driver = self.gd = await WebGpuPspDrawDriver.create(')
        .replaceAll('listProcessor = createLists()', 'listProcessor = self.lp = createLists()')
    await route.fulfill({response, body})
})
await page.locator('#load_file').setInputFiles(discPath)
```

[WorkerRuntime](../../src/emu/emulator_worker.ts) and the [GE driver and list processor](../../src/emu/gpu_worker.ts) are local variables in different JavaScript environments. The substitutions retain them in the respective worker globals. The player on the main thread cannot directly inspect those globals. The substitutions depend on exact strings in the development bundle. Verify the matches after a rebuild. A missing handle can also mean the browser chose a fallback. Reacquire workers after every game restart. Remove the routes and reload to return to a clean player.

### Read the CPU and resolve a real syscall

Wait for the game to start. Run the following in a separate callback. Its two hardcoded address ranges belong to this disc revision. For a new game, first collect just the register rows and select the range around the repeating PC or return address. A zero thread count can mean loading is still in progress.

```js
const cpu = page.workers().find(w => new URL(w.url()).pathname.endsWith('/emulator_worker.js'))
if (!cpu) throw new Error('CPU worker has not started')
return cpu.evaluate(() => {
    const {threadManager, memory, display} = self.ec.emulator
    const threads = threadManager.threads.elements
    const hex = n => '0x' + (n >>> 0).toString(16).padStart(8, '0')
    const registers = threads.map(t => ({
        id: t.id, name: t.name, pc: hex(t.state.PC), ra: hex(t.state.RA),
        sp: hex(t.state.SP), priority: t.priority, wait: t.waitingName,
        suspended: t.suspended, runUs: t.runMicroseconds
    }))
    const thread = threads.find(t => t.name === 'user_main') ?? threads[0]
    const lines = []
    const previous = console.error
    try {
        console.error = line => lines.push(String(line))
        thread.state.dump_asm(0x08903bb8, 8)
        thread.state.dump_asm(0x08b7b5a8, 2)
    } finally {
        console.error = previous
    }
    const pc = 0x08903bd0
    const relativeTarget = hex(pc + 4 + ((memory.lwu(pc) << 16 >> 16) * 4))
    const code = (memory.lwu(0x08b7b5ac) >>> 6) & 0xfffff
    const fn = thread.state.syscallManager.getNativeFunction(code)
    const syscall = fn && {code, name: fn.name, nid: hex(fn.nid)}
    return {syscall, registers, lines, relativeTarget, vblanks: display.vblankCount,
        clockUs: threadManager.clock.microseconds}
})
```

[CpuState.dump_asm](../../src/core/cpu/cpu_core.ts) calls [MipsDisassembler](../../src/core/cpu/cpu_assembler.ts) on the current words in emulated RAM. These are Allegrex instructions. The separate JS and Wasm dumps show host code produced by our dynarec. Capturing `console.error` here is synchronous and temporary. For a longer trace, collect a bounded sample in memory and return plain values.

| Address | What the instructions establish |
| --- | --- |
| `08903BB8` | Store the caller's structure size of 28 at `sp + 20`. |
| `08903BBC` and delay slot | Call `08B7B5A8` and pass `sp + 20` in `a0`. |
| `08B7B5A8` and delay slot | Return through `jr ra` with syscall word `0000104C`. In this run the code is 65 and resolves to `ThreadManForUser` NID `0x627E6F3A`. |
| `08903BC4` | Read `sp + 24`, the status field four bytes into the record. This overwrites the return register. |
| `08903BC8` | A taken `beql` skips the spin if status is zero. Its delay slot is annulled when the branch falls through. |
| `08903BD0` | Word `1000FFFF` branches unconditionally to itself, followed by a NOP. |

The disassembler printed `UNHANDLED[%O]` and `UNHANDLED[%C]` for these operands. The code above computes the branch destination as PC + 4 + 4 × signed low halfword, then extracts the 20-bit syscall number from bits 25 through 6 of the syscall word. Internal syscall numbers can change across launches. Match the library and NID. On the broken build the status stayed at `0xFFFFFFFF`. Returning success alone could never satisfy that load. The [system status fix](2026-12-23-dante-system-status.md) writes the bounded record. Reading these instructions after the fix verifies the code and import, while reproducing the old spin needs an earlier build.

## 3. Follow the guest's data and control flow

**HLE imports.** Resolve the stub through [SyscallManager](../../src/core/cpu/cpu_core.ts) and [ModuleManager](../../src/hle/manager/module.ts). Check the import table size, library version, aliases and NID. Count calls first. For a candidate, record thread, PC, RA, argument registers, the relevant pointed-to bytes before and after, return registers and guest time. For a delayed HLE result, check the buffer and return value when the thread resumes. A list of unresolved names alone was misleading in Dante. In [Jeanne d'Arc](2026-12-21-jeanne-wait-release.md), an interrupt changed a valid font creation result into a wait error.

**Threads and synchronization.** Repeat short snapshots. A rising per-thread run time with the same PC suggests a hot loop. For a sleeping thread, identify the owner of the expected event. Trace enqueue, priority, wait type, callback, timer deadline, wake result and the next scheduled PC in order. Separate guest timeouts from a host promise that has not settled. Compare with and without workers. [Jeanne's remote draw wait](2026-12-21-jeanne-remote-draw-sync.md) kept presenting frames after the list stopped advancing. A controlled clock also helped reproduce a [mailbox ordering race](2026-12-19-ge-stall-ordering-clock.md).

**CPU correctness.** Run the same instruction sequence under the interpreter, JS dynarec and Wasm. Compare PC, delay slot, exact GPR and FPR bits, VFPU lanes, prefixes, condition flags and stores at the first divergence. Include branch-likely annulment, signed zero, NaNs, overlapping destinations and exception exits. Inspect generated regions, direct links, exits to helpers and cache invalidation when code is replaced. An old syscall in [God of War](2026-12-19-god-of-war-kernel-code-invalidation.md) came from a stale compiled import stub after PRX reload. [VFPU reductions](2026-12-20-origins-vfpu-compare-sum.md) needed a prefix histogram to identify the common case.

**Memory and I/O.** Log the narrowest relevant range. Compare addresses, aliases, byte order, lengths, strides, guard bytes, producer and consumer. Follow file open, seek, requested bytes, actual bytes, result and retry count. Distinguish sectors from bytes, missing optional files from required ones and a legitimate short read from an error. [Contagion](2026-12-22-contagion-umd-eof.md) retried an oversized final block. In [Daxter](2026-12-20-daxter-legacy-mpeg.md) the text files existed. A version-dependent MPEG structure overwrote the adjacent handle and left the game using the introduction's small text table.

## 4. Trace graphics from list to presentation

1. **Locate the frame.** Repeat the same inputs from the same save. Use the same display-copy number or list milestone. Fixed sleeps captured the restored image on both builds in Dante. Count VBlanks, list submissions, actual new draws, swaps and presentations separately. Detect A/B/A/B repeats with a short history of image hashes.
2. **Follow the GE list.** Record list ID, command address, stall address, FINISH, SIGNAL, END, updates, callback ordering and sync result. Compare command words when queued and when executed. [Resistance](2026-12-21-resistance-worker-command-reuse.md) reused command memory for vertex data while the worker was still reading it.
3. **Isolate the producer and consumer.** Trace the selected color and depth target, texture source, format, pitch, mip level, CLUT, swizzle, UVs and destination rectangle. Compare a pixel or a small region before and after each relevant transfer. Hash bytes at enqueue and submission. [Gran Turismo](2026-12-20-gran-turismo-ram-glyphs.md) had 32 distinct glyph images at enqueue and a shared mutable view at submission.
4. **Change one variable.** Compare 1× and 4×, fast and accurate, worker and local GE, filtered and unfiltered, or native RAM and resident surfaces. Temporarily isolate culling, scissor, depth, stencil, alpha test and blending. Test interacting stages together if independent toggles do nothing. [Jeanne's invisible villagers](2026-12-21-jeanne-stencil-5551.md) became visible when both alpha testing and blending were disabled. This led to the one-bit stencil error in RGBA5551. Re-enable the tests before validating the fix.
5. **Check ownership.** Trace CPU writes, GE transfers, overlap, cache invalidation, texture snapshots and readbacks. Distinguish stale channels from a whole stale texture. Measure how much data a one-word CPU load forces across the GPU boundary. [Contagion](2026-12-22-contagion-color-probe.md) downloaded a 512 × 544 surface to answer one pixel query.
6. **Measure effective resolution.** Inspect the last blit as well as canvas dimensions. For [Dante's eight-sprite copy](2026-12-23-dante-display-grid.md), capture the 40th copy at 1920 × 1088 and count adjacent green-channel changes above 18 by column modulo four. Before the fix all 31,481 changes occurred on phase zero. Afterward all four phases contained detail. This is a useful diagnostic on a detailed scene with nearest sampling. Filtering and static artwork can change that distribution.
7. **Separate capture from timing.** When page capture stalled, copy the presented color texture to a WebGPU staging buffer, submit, await mapping, copy bytes before unmapping and destroy the buffer. Respect texture format and 256-byte row alignment. Export a PNG from an offscreen canvas. This measures a specific surface before any later browser composition. For final appearance also inspect the page. GPU downloads, screenshots and resizing can perturb frame time.

## 5. Separate simulation speed from presentation rate

Run this callback in the same page after loading a slot. Each clock delta uses the same worker for both endpoints. Keep the uninstrumented control run free of per-draw wrappers, screenshots and tracing.

```js
const worker = name => page.workers().find(w => new URL(w.url()).pathname.endsWith('/' + name))
const cpu = worker('emulator_worker.js'), gpu = worker('gpu_worker.js')
const sample = async () => Promise.all([
    cpu.evaluate(() => {
        const e = self.ec.emulator
        return [e.threadManager.clock.microseconds / 1000, e.display.vblankCount, performance.now()]
    }),
    gpu.evaluate(() => [self.gd.stats.presentedFrames, self.gd.frame.ratio, performance.now()])
])
const [[g0, v0, c0], [p0, , t0]] = await sample()
await page.waitForTimeout(5000)
const [[g1, v1, c1], [p1, scale, t1]] = await sample()
return {scale, fps: 1000 * (p1 - p0) / (t1 - t0), vblanks: v1 - v0,
        guestMs: g1 - g0, speed: (g1 - g0) / (c1 - c0)}
```

- **Interpret the result.** Speed 1.0 means one second on the PSP per wall second. The verified Dante sample gave 30.2 presentations/s at 4× but only 3.80 seconds of guest time and 228 VBlanks in about five seconds. [Puyo Pop Fever](2026-12-20-puyo-interrupt-frame-pacing.md) ran its guest clock too fast. Use the game's own cadence and scene changes to interpret FPS.
- **Measure startup and steady state separately.** Sample short windows from a cold restore and longer windows after warming up. Keep inputs, settings and scene fixed. Repeat control, experiment and control. Compare distributions and stalls as well as the mean. [Tekken's cold launch](2026-12-19-tekken-cold-cpu-profile.md) approached 60 FPS once warm.
- **Profile the right worker.** In Chrome attach a CDP session to the emulator worker, enable the CPU profiler, sample a bounded interval and aggregate hit counts by function and caller. Check generated code and the PCs of frequent Wasm exits. Separate compilation cost, arithmetic, register copies, helper calls and syscall frequency. Anonymous functions can share a label. Retain the script and line when grouping them. See [CPU polling](2026-12-23-dante-cpu-polling.md) and [register sharing](2026-12-23-dante-worker-registers.md).
- **Measure waiting.** Count and time CPU `Atomics.wait`, GE mailbox operations, draw processing, `getImageData`, submissions, mapped reads and queue completion separately. Record request sizes. Time until an async result resolves as well as time spent issuing it. Overlapping GPU and CPU durations cannot be summed as serial time. Restore wrapped methods in a `finally` block.
- **Test pacing explicitly.** Alternate [fast-forward](2026-12-22-player-fast-forward.md) off, on and off over equal windows. In Dante's Bink intro the PSP advanced 2.56, 2.71 and 2.60 seconds per three wall seconds. Removing the host wait alone gave little headroom.

## 6. Diagnose movies and audio at each boundary

Trace file offsets and refill progress, stream selection, registered handles, access-unit sizes and timestamps, decoder calls, output sizes and final consumption. Check for end of stream, repeated offsets and guest waits. An HLE and a guest module can disagree about handle ownership, as in [Contagion](2026-12-22-contagion-mpeg-au-mode.md).

- **Flicker.** Hash the decoded picture and the visible output independently. In [Chains of Olympus](2026-12-20-god-of-war-video-vram.md) decoded pictures kept changing while the display alternated between two stale color buffers.
- **Silent audio.** Verify audio unlock, chosen language track, compressed data, decoded PCM peak or RMS, channel volume and output. A nonzero byte count can contain silence. Compare consecutive frames to a known decoder, including sample count, sign, gain, channel order, preroll and tail. See [Ghost of Sparta](2026-12-20-ghost-of-sparta-atrac-tones.md) and [the packet tests](../../test/hle/atracTest.ts).
- **Choppy audio.** Compare supplied PCM duration (frames divided by sample rate), packet intervals, queue depth, underflows and callback cadence. [MediEvil](2026-12-20-medievil-loading-audio.md) delivered about 139 ms of audio every 240–270 ms. A deeper queue alone could only postpone the shortage. Measure the transition separately from the movie on either side.

## 7. Check persistence, browser state and controls

- **Save states.** Verify the write reached storage, restart the game in the same profile, load the slot, then check new draws, audio, input, pending waits and the next save. A warm in-memory rewind can hide a failed write. Capture the worker stack before the UI reduces it to a message. For an incompatible object, compare saved anchors with `persistentState.bindings.objects`, then check prototype, view layout, registered callbacks and module NIDs. A missing [counter object](2026-12-23-dante-cold-counter-restore.md) and a [renamed HLE handler](2026-12-20-native-export-restore.md) gave the same user-facing error. Preserve validation.
- **Cross-build checks.** Compare library registrations on a cold launch and after restoring an older slot. A running game can still fail on the next PRX load. In [Dante's older slot](2026-12-23-hle-catalog-restore.md), three newer registrations disappeared. In the CPU worker, inspect `self.ec.emulator.context.moduleManager`. Check the expected library, resolve the exact NID and verify that driver aliases share their user module. Run lookups that initialize modules in a separate test run so the probe cannot change the baseline.
- **Observer effects.** An own-property wrapper installed on the display in one test made the serializer see an unregistered function. Remove temporary hooks and repeat a real persistent round trip before diagnosing the serializer. Restore the original property descriptor or remove the temporary own property when the method originally came from a prototype.
- **Storage.** Compare directory listings, actual paths and bytes in a fresh second profile. Delay, fail and retry mocked network responses. Inspect local commits and the background transfer independently. [Puzzle Bobble](2026-12-21-dropbox-local-game-save.md) waited on a remote listing before any local record existed. For [login persistence](2026-12-22-dropbox-installed-session.md), close and reopen the same profile and inspect request counts without logging tokens.
- **Launcher and input.** Check the loaded build and cached assets, JS exceptions, DOM focus and active worker after reload, rotation and backgrounding. Trace pointer IDs, capture, move, cancel, release, keyboard and gamepad edges to the final PSP bitmask or analog value. Test diagonals, multiple touches and neutral on release. The [analog stick](2026-12-21-touch-stick-diagonals.md) looked fully deflected while the game read 218,218. Verify Safari-specific behavior on a device before claiming coverage.

## 8. Turn a trace into a regression

1. Compare [PPSSPP](https://github.com/hrydgard/ppsspp/tree/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE) and [Jpcsp](https://github.com/jpcsp/jpcsp/tree/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE) by the active code path. Record revisions. The [reference guide](../../.agents/skills/psp-emulator-references/SKILL.md) lists the CPU, GE and SDK sample entry points. Run the [HLE comparison](2026-12-22-hle-reference-inventory.md) to find candidates. Resolution alone says nothing about ABI accuracy.
2. Reduce the observation to a failing import, MIPS block, command list, PCM fixture, file operation or state round trip. Assert returned codes, exact byte ranges, untouched guards and the next observable transition. Prefer PSP autotest results where the references disagree. Keep uncertain hardware behavior explicit.
3. Compare the parent and candidate using the same fixture and inputs. Build the previous code separately to avoid mixing assets or editing a working tree mid-test. Repeat timing-sensitive failures alone and under load. Preserve a record of initial failures even if a rerun passes.
4. Remove probes. Exercise the original sequence from boot as well as from the slot. Keep tests and the general implementation in source control. Include matched before/after captures only for a visible fix.

```sh
npm run -s hle:compare -- "$ppsspp" "$jpcsp" --module=ThreadManForUser --missing
npm run unit_test
npm run integration_test -- --psp-test=threads/scheduling/scheduling
npm run integration_test -- --interpreted --psp-test=threads/scheduling/scheduling
npm run integration_test -- --wasm --psp-test=threads/scheduling/scheduling
```

## Verification and limits

Replayed the three JavaScript examples in an isolated Chrome profile against the Spanish disc and the post-intro state. Verified the PC-relative target, resolved NID, 4× driver ratio and paired clock measurements. Addresses, worker bundle strings, private field names, syscall indices and timing depend on the build and game. The linked entries describe individual experiments. The examples require the local two-worker WebGPU path and a game supplied by the tester.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
