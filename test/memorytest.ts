
import {DataCacheOperation} from "../src/core/cpu_data_cache";
import {CpuConfig, CpuState, SyscallManager} from "../src/core/cpu/cpu_core";
import {allocateWorkerRam, createSharedMemory, getMemoryInstance, Memory} from "../src/core/memory";
import {EmulatorContext} from "../src/emu/context";
import {ModuleManager} from "../src/hle/manager/module";
import {SceKernelErrors} from "../src/hle/SceKernelErrors";
import {registerModulesAndSyscalls} from "../src/hle/pspmodules";
import {assert, before, after, it, describe} from "./@microtest";

export function ext() { }

const memory = getMemoryInstance()

describe('memory', function () {
    it('shares the last word of extended RAM between CPU and GE with either worker allocation', () => {
        const size = 64 * 1024 * 1024;
        for (const wasm of [false, true]) {
            const ram = allocateWorkerRam(wasm, size);
            const cpu = createSharedMemory(ram, size).memory;
            const ge = createSharedMemory(ram, size).memory;
            cpu.sw(0x0bfffffc, 0x12345678);
            assert.equal(ge.lw(0x0bfffffc), 0x12345678);
            assert.equal(ge.mainRamSize, size);
        }
    });

    it('uses physical VRAM directly for scalar accesses and observes ownership within a run', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS, alias = base | 0x40000000;
        const pages = new Int32Array(new SharedArrayBuffer(Memory.EDRAM_SIZE / Memory.VRAM_PAGE_SIZE * 4));
        const waits: number[] = [];
        memory.setVramAccessHandler(address => waits.push(address - base), pages);
        const map = memory.mapVramAddress.bind(memory);
        const mapped: number[] = [];
        memory.mapVramAddress = address => { mapped.push(address); return map(address); };
        for (let i = 0; i < 32; i++) {
            Atomics.store(pages, 0, +(i === 17));
            memory.sw((i % 2 ? alias : base) + i * 4 + 3, i);
        }
        assert.equal(mapped.length, 0);
        assert.equal(waits.join(), '68');
        const dirty = memory.takeCpuVramWriteRanges();
        assert.equal(dirty.length, 1);
        assert.equal(dirty[0].start, base);
        assert.equal(dirty[0].end, base + 128);

        const physical = alias + Memory.VRAM_PAGE_SIZE;
        memory.sb(physical, 0x42);
        memory.sh(physical + 3, 0x1234);
        memory.swc1(physical + 7, 0.5);
        assert.equal(memory.lbu(physical), 0x42);
        assert.equal(memory.lhu(physical + 2), 0x1234);
        assert.equal(memory.lwc1(physical + 4), 0.5);
        assert.equal(mapped.length, 0);

        const mirror = base + Memory.EDRAM_SIZE;
        memory.sw(mirror, 0x12345678);
        assert.equal(mapped.join(), String(mirror));
        memory.setVramAccessHandler();
        for (let i = 0; i < 32; i++) assert.equal(memory.lw(base + i * 4), i);
        assert.equal(memory.lw(map(mirror)), 0x12345678);
    });

    it('checks shared GE ownership on each VRAM store and still publishes clean-page writes', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS, pageSize = Memory.VRAM_PAGE_SIZE;
        const pages = new Int32Array(new SharedArrayBuffer(Memory.EDRAM_SIZE / pageSize * 4));
        const calls: number[] = [];
        memory.setVramAccessHandler(address => calls.push(address - base), pages);
        const address = 0x40000000 | base;
        memory.sw(address + pageSize - 1, 0x11223344);
        assert.equal(calls.length, 0);
        Atomics.store(pages, 1, 1);
        memory.sw(address + pageSize, 0x55667788);
        Atomics.store(pages, 1, 0);
        memory.sw(address + pageSize + 4, 0x12345678);
        assert.equal(calls.join(), String(pageSize));
        const ranges = memory.takeCpuVramWriteRanges();
        assert.equal(ranges.length, 1);
        assert.equal(ranges[0].start, base + pageSize - 4);
        assert.equal(ranges[0].end, base + pageSize + 8);

        const mirror = base + Memory.EDRAM_SIZE * 3;
        const physical = memory.mapVramAddress(mirror);
        Atomics.store(pages, (physical - base) / pageSize | 0, 1);
        memory.sw(mirror, 19);
        assert.equal(calls[1], physical - base);
        let resolved = false;
        memory.deferVramWrite(base, 8, 8, dst => { if (dst) { resolved = true; dst.fill(42); } });
        memory.sw(base, 12);
        assert.ok(resolved);
        memory.setVramAccessHandler();
        assert.equal(memory.lwu(base), 12);
        assert.equal(memory.lbu(base + 4), 42);
        assert.equal(memory.lwu(physical), 19);
        assert.equal(memory.lwu(base + pageSize - 4), 0x11223344);
        assert.equal(memory.lwu(base + pageSize), 0x55667788);
        assert.equal(memory.lwu(base + pageSize + 4), 0x12345678);
    });

    it('checks live GE ownership before reading scalar values from physical VRAM pages', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 4096);
        const ge = createSharedMemory(buffer, 4096).memory;
        const base = Memory.DEFAULT_FRAME_ADDRESS, pageSize = Memory.VRAM_PAGE_SIZE;
        const pages = new Int32Array(new SharedArrayBuffer(Memory.EDRAM_SIZE / pageSize * 4));
        const reads: number[] = [];
        cpu.setVramAccessHandler((address, size, writing) => {
            assert.equal(writing, false);
            reads.push(address);
            if (size === 2) ge.sh(address, 0x1234);
            if (size === 4) ge.swc1(address, 0.5);
        }, pages);
        ge.sb(base + pageSize - 1, 0x42);
        assert.equal(cpu.lbu((base | 0x40000000) + pageSize - 1), 0x42);
        assert.equal(reads.length, 0);

        const address = base + pageSize;
        Atomics.store(pages, 1, 1);
        assert.equal(cpu.lhu(address + 1), 0x1234);
        Atomics.store(pages, 1, 0);
        assert.equal(cpu.lhu(address), 0x1234);

        const mirror = base + Memory.EDRAM_SIZE * 3 + pageSize * 2;
        const physical = cpu.mapVramAddress(mirror);
        Atomics.store(pages, (physical - base) / pageSize | 0, 1);
        assert.equal(cpu.lwc1(mirror), 0.5);
        assert.equal(reads.join(), [address, physical].join());

        const local = base + pageSize * 4;
        cpu.deferVramWrite(local, 4, 4, dst => dst?.fill(0x5a));
        assert.equal(cpu.lwu(local), 0x5a5a5a5a);
        assert.equal(reads[reads.length - 1], local);
        cpu.setVramAccessHandler(address => reads.push(address));
        assert.equal(cpu.lbu(base), 0);
        assert.equal(reads[reads.length - 1], base);
    });

    it('resolves both VRAM runs when the GE reads across a mirror boundary', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const address = base + Memory.EDRAM_SIZE * 3 + 30;
        const first = memory.mapVramAddress(address), second = memory.mapVramAddress(address + 2);
        memory.sh(first, 0x2211);
        memory.deferVramWrite(second, 4, 4, dst => dst?.set([0x33, 0x44, 0x55, 0x66]));
        const reads: string[] = [];
        memory.setVramAccessHandler((start, size) => reads.push(`${start - base}/${size}`));
        assert.equal(memory.readGeBytes(address, 6).join(), '17,34,51,68,85,102');
        assert.equal(reads.join(), `${first - base}/2,${second - base}/4`);
    });

    it('does not probe a framebuffer word containing a newer CPU byte', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pending = memory.deferVramWrite(base, 8, 8, dst => dst?.fill(0x12));
        pending.readColor = () => { throw new Error('Partly replaced color word'); };
        memory.invalidateVramRanges([{start: base + 1, end: base + 2}]);
        memory.sb(base + 1, 0xab);
        memory.readVramRange(base, 4);
        assert.equal(memory.lwu(base), 0x1212ab12);
        memory.flushVramWrites();
        assert.equal(memory.lwu(base), 0x1212ab12);
    });

    it('bounds prefetched color ranges and preserves newer CPU pixels when falling back', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pending = memory.deferVramWrite(base, 256, 256, dst => dst?.fill(0x5a));
        let probes = 0;
        pending.readColor = address => { probes++; return address; };
        for (let i = 0; i < 16; i++) {
            const address = base + i * 8;
            assert.equal(memory.lwu(address), address);
            memory.sw(address, 0xabcdef00 + i);
        }
        assert.equal(memory.lwu(base + 128), 0x5a5a5a5a);
        assert.equal(probes, 16);
        for (let i = 0; i < 16; i++) assert.equal(memory.lwu(base + i * 8), 0xabcdef00 + i);
    });

    it('preserves a single newer byte when probing an overlapping depth halfword', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pending = memory.deferVramWrite(base, 8, 8, dst => dst?.fill(0x12));
        pending.readHalfword = () => 0x1212;
        assert.equal(memory.lhu(base), 0x1212);
        memory.invalidateVramRanges([{start: base + 3, end: base + 4}]);
        memory.sb(base + 3, 0xab);
        assert.equal(memory.lhu(base + 2), 0xab12);
        memory.flushVramWrites();
        assert.equal(memory.lhu(base + 2), 0xab12);
    });

    it('locates an early overwrite without scanning all later VRAM intervals', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pending = memory.deferVramWrite(base, 8192, 8192, () => {});
        const spans = Array.from({length: 512}, (_, i) => {
            const start = base + 16 * i + 4;
            return {start, end: start + 4};
        });
        let probes = 0;
        pending.overwritten = new Proxy(spans, {
            get(target, key, receiver) {
                if (key !== 'length') probes++;
                return Reflect.get(target, key, receiver);
            }
        });
        memory.invalidateVramRanges([{start: base + 24, end: base + 28}]);
        assert.ok(probes < 32, `Looked up ${probes} intervals`);
        assert.equal(spans[1].end, base + 28);
        assert.equal(spans.length, 512);
    });

    it('checks a framebuffer between fragmented CPU writes without visiting every range', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        for (let i = 0; i < 4096; i++) memory.markVramWrite(base + i * 32, 15);
        let probes = 0;
        memory['cpuVramWrites'] = new Proxy(memory['cpuVramWrites'], {
            get(target, key, receiver) {
                if (key !== 'length') probes++;
                return Reflect.get(target, key, receiver);
            }
        });
        const middle = base + 2048 * 32;
        assert.equal(memory.takeCpuVramWrites(middle + 15, 17), undefined);
        assert.ok(!memory.hasCpuVramWrites(base + 4096 * 32, 1024));
        assert.ok(memory.hasCpuVramWrites(middle + 15, 18));
        assert.ok(memory.cpuVramWritesCover(middle, 15));
        assert.ok(!memory.cpuVramWritesCover(middle + 14, 19));
        assert.ok(probes < 100, `Looked up ${probes} intervals`);
        const dirty = memory.takeCpuVramWrites(middle + 14, 19, 32)!;
        assert.equal(dirty.start, middle + 14);
        assert.equal(dirty.end, middle + 33);
        assert.equal(dirty.rowBytes, 0);
        assert.ok(!memory.hasCpuVramWrites(middle + 14, 19));
        assert.ok(memory.cpuVramWritesCover(middle, 14));
        assert.ok(memory.cpuVramWritesCover(middle + 33, 14));
    });

    it('extends consecutive VRAM stores up to a gap and merges ranges only when they touch', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const take = () => memory.takeCpuVramWriteRanges().map(r => [r.start - base, r.end - base].join('-')).join();
        for (const offset of [64, 32, 12, 0, 4]) memory.sw(base + offset, 1);
        assert.ok(!memory.hasCpuVramWrites(base + 8, 4));
        memory.sw(base + 8, 2);
        assert.equal(take(), '0-16,32-36,64-68');
        // The next series starts in an empty list, then a partial flush splits it.
        memory.writeUint8Array(base, new Uint8Array(32));
        memory.takeCpuVramWrites(base + 8, 16);
        for (const offset of [8, 12, 16, 20]) memory.sw(base + offset, 3);
        assert.equal(take(), '0-32');
    });

    it('keeps scanout padding lazy until a CPU read and resolves a write that crosses the next row', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS + 4;
        const downloads: number[] = [];
        for (const [offset, bytes] of [[8, 8], [28, 8]]) {
            memory.deferVramWrite(base + offset, bytes, bytes, destination => {
                if (!destination) return;
                downloads.push(offset);
                destination.fill(offset);
            });
        }
        const display = memory.readDisplay(base, 40, 16, 8);
        assert.equal(downloads.join(), '28');
        assert.equal(display[32], 28);
        assert.equal(memory.lbu(base + 15), 8);
        assert.equal(downloads.join(), '28,8');
    });

    it('only skips read-only access entirely inside a coherent framebuffer suffix', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const defer = () => memory.deferVramWrite(base, 64, 16, dst => {
            if (dst) for (let y = 0; y < 64; y += 16) dst.fill(0x71, y, y + 12);
        }, base, {writtenRowBytes: 16, dirtyRowBytes: 12, replaceOverlaps: true});
        memory.sw(base + 12, 0x12345678);
        const first = defer();
        assert.equal(memory.lwu(base + 12), 0x12345678);
        assert.equal(memory.readBytes(base + 12, 4)[0], 0x78);
        assert.ok(memory.hasPendingVramWrite(base, first));
        assert.equal(memory.readBytes(base + 15, 2)[1], 0x71);
        assert.ok(!memory.hasPendingVramWrite(base, first));
        const next = defer();
        memory.writeUint8Array(base + 28, Uint8Array.of(7, 8));
        assert.ok(!memory.hasPendingVramWrite(base, next));
        assert.equal(memory.lhu(base + 28), 0x0807);
        memory.deferVramWrite(base + 12, 4, 4, () => {});
        const overlap = defer();
        memory.lbu(base + 12);
        assert.ok(!memory.hasPendingVramWrite(base, overlap));
    });

    it('reads one page of a pitched display without downloading the adjacent page', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS, pitch = 2048, width = 960;
        for (const [offset, displayed] of [[0, width], [width, 0]]) {
            const start = base + offset;
            let reads = 0;
            memory.deferVramWrite(start, 3 * pitch + width, pitch, pixels => {
                if (!pixels) return;
                reads++;
                for (let i = 0; i < 4; i++) pixels.fill(0x71, i * pitch, i * pitch + width);
            }, start, {writtenRowBytes: width});
            memory.readDisplay(base + displayed, 3 * pitch + width, pitch, width);
            assert.equal(reads, 0);
            const overlap = memory.readDisplay(base + width - 1, 2 * pitch + 2, pitch, 2);
            assert.equal(reads, 1);
            assert.equal(overlap[offset ? 1 : 0], 0x71);
        }
    });

    it('recognizes pitched VRAM writes only for equal runs on consecutive rows', () => {
        const {memory} = createSharedMemory(undefined, 4096);
        const base = Memory.DEFAULT_FRAME_ADDRESS, pitch = 1024;
        const take = () => memory.takeCpuVramWrites(base, 4 * pitch, pitch);
        memory.sw(base + 4 * pitch, 1);
        for (const y of [2, 0, 1]) memory.sw(base + y * pitch + 20, 2);
        assert.equal(take()!.rowBytes, 4);
        assert.equal(take(), undefined);
        assert.ok(memory.hasCpuVramWrites(base + 4 * pitch, 4));
        for (const offset of [2 * pitch, pitch + 4, pitch]) {
            memory.sw(base, 3);
            if (offset === pitch) memory.sh(base + offset, 4);
            else memory.sw(base + offset, 4);
            assert.equal(take()!.rowBytes, 0);
        }
    });

    it('reconciles cached and bus writes before switching to coherent RAM', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 4096);
        const {memory: ge} = createSharedMemory(buffer, 4096);
        const address = Memory.MAIN_OFFSET + 128;
        const alias = address | 0x40000000;
        cpu.sw(address, 0x11223344);
        cpu.lw(address + 64);
        cpu.sw(alias + 64, 0x12345678);
        assert.equal(ge.readGeWord(address >>> 2), 0);
        assert.equal(cpu.lw(address + 64), 0);

        cpu.setDataCacheEnabled(false);
        assert.equal(ge.readGeWord(address >>> 2), 0x11223344);
        assert.equal(cpu.lw(address + 64), 0x12345678);
        cpu.sw(address, 0x12340000);
        cpu.sh(alias, 0x5678);
        cpu.maintainDataCache(DataCacheOperation.Invalidate);
        assert.equal(cpu.lw(address), 0x12345678);
        assert.equal(ge.readGeBytes(address, 4)[0], 0x78);
        cpu.setDataCacheEnabled(true);
        cpu.sw(address, 9);
        assert.equal(cpu.lw(alias), 0x12345678);
        assert.equal(cpu.lw(address), 9);
    });

    it('writes back and invalidates a kernel cache range through the shared PSP import NID', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 4096);
        const {memory: ge} = createSharedMemory(buffer, 4096);
        const context = new EmulatorContext();
        context.memory = cpu;
        const syscalls = new SyscallManager(context);
        const modules = new ModuleManager(context);
        registerModulesAndSyscalls(syscalls, modules);
        const state = new CpuState(cpu, syscalls, new CpuConfig());
        const call = (library: string, address: number, size: number) => {
            const writeback = modules.getByName(library).getByNid(0x34B9FA9E);
            assert.ok(writeback, `${library} must export sceKernelDcacheWritebackInvalidateRange`);
            state.setGPR(4, address);
            state.setGPR(5, size);
            writeback.call(context, state);
            return state.V0 >>> 0;
        };

        const address = Memory.MAIN_OFFSET + 64;
        const kernel = address | 0x80000000;
        const uncached = address | 0x40000000;
        cpu.sw(address, 0x11223344);
        cpu.sw(address + 64, 0x55667788);
        assert.equal(ge.readGeWord(address >>> 2), 0);
        assert.equal(call('UtilsForUser', kernel, 4), SceKernelErrors.ERROR_INVALID_POINTER);
        assert.equal(call('UtilsForKernel', kernel, -1), SceKernelErrors.ERROR_INVALID_SIZE);
        assert.equal(ge.readGeWord(address >>> 2), 0);

        assert.equal(call('UtilsForKernel', kernel, 4), 0);
        assert.equal(ge.readGeWord(address >>> 2), 0x11223344);
        assert.equal(ge.readGeWord((address + 64) >>> 2), 0);
        cpu.sw(uncached, 7);
        assert.equal(cpu.lw(address), 7);
    });

    it('shares the GE bus view and VRAM with a second memory instance', () => {
        const ramSize = 4096;
        const {memory: cpu, buffer} = createSharedMemory(undefined, ramSize);
        const {memory: ge} = createSharedMemory(buffer, ramSize);
        const list = Memory.MAIN_OFFSET + 64;

        cpu.sw(list, 0x0c000000);
        assert.equal(ge.readGeWord(list >>> 2), 0);
        assert.equal(ge.readGeBytes(list, 4)[3], 0);
        cpu.maintainDataCacheLine(DataCacheOperation.Writeback, list);
        assert.equal(ge.readGeWord(list >>> 2), 0x0c000000);
        assert.equal(ge.readGeBytes(list, 4)[3], 0x0c);

        cpu.enableWasmMemory();
        ge.sw(Memory.DEFAULT_FRAME_ADDRESS, 0x12345678);
        assert.equal(cpu.lwu(Memory.DEFAULT_FRAME_ADDRESS), 0x12345678);
        const vram = cpu.getPointerStream(Memory.DEFAULT_FRAME_ADDRESS, 4)!;
        const captured = vram.toArrayBuffer();
        assert.ok(captured instanceof ArrayBuffer);
        vram.writeUInt32(0x87654321);
        assert.equal(ge.lwu(Memory.DEFAULT_FRAME_ADDRESS), 0x87654321);
        assert.equal(new DataView(captured).getUint32(0, true), 0x12345678);
    });

    it('fetches GE RAM commands directly from both ways of the shared cache', () => {
        const {memory: cpu, buffer} = createSharedMemory(undefined, 0x4000);
        const {memory: ge} = createSharedMemory(buffer, 0x4000);
        const first = Memory.MAIN_OFFSET + 12;
        const second = first + 0x2000;
        for (const [address, word] of [[first, 0x9abcdef0], [second, 0x12345678]]) {
            cpu.sw(address | 0x40000000, word);
            cpu.sw(address, 0x0c000000);
        }

        const read = ge.lwu.bind(ge);
        let genericReads = 0;
        ge.lwu = address => { genericReads++; return read(address); };
        assert.equal(ge.readGeWord(first >>> 2), 0x9abcdef0);
        assert.equal(ge.readGeWord(second >>> 2), 0x12345678);
        cpu.maintainDataCacheLine(DataCacheOperation.Writeback, second);
        assert.equal(ge.readGeWord(second >>> 2), 0x0c000000);
        assert.equal(genericReads, 0);
    });

	it('memory_hash', () => {
		for (let n = 0; n < 400; n++) {
			memory.hash(0x08000000, 1 * 1024 * 1024);
		}
	});
});
