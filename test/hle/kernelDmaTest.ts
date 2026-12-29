import type {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

const allocate = 0x59615199, free = 0x745E19EF, assign = 0xF64BAB99;
const setup = 0xCE467D9B, setCallback = 0xD0358BE9, enqueue = 0x3BDEA96C, sync = 0xDB286D65;

describe('PSP kernel DMA', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`copies through DMACPlus kernel firmware imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const source = 0x08830000, destination = 0x88010000;
                const aliases = [0xC7D33466, 0x558CDFAB, 0x70DB6434, 0x2C5FC1E3];
                for (const [index, nid] of aliases.entries()) {
                    memory.memset(source, 0x30 + index, 16);
                    assert.equal(call('sceDmacplus_driver', nid, destination, source, 16), 0);
                    assert.equal(memory.getPointerStream(destination, 16)!.readUInt8(), 0x30 + index);
                }
                assert.equal(call('sceDmac', 0x617F3FE6, destination, source, 16), SceKernelErrors.ERROR_PRIV_REQUIRED);
                assert.equal(call('sceDmacplus_driver', 0x2C5FC1E3, destination, 0, 16), SceKernelErrors.ERROR_INVALID_POINTER);
            } finally {
                emulator.stop();
            }
        });

        it(`copies linked system-controller buffers into Media Engine RAM on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {mediaEngine} = emulator.context;
                const {memory, modules, call} = syscallFixture(interpreted, emulator.context);
                const meMemory: Memory = Reflect.get(mediaEngine, 'memory');
                const source = 0x08830000, list = source + 0x100;
                const destination = call('sceMeMemory_driver', 0x92D3BAA1, 16);
                assert.equal(destination, 0x10000);
                memory.getPointerStream(source, 8)!.writeUInt32(0x12345678).writeUInt32(0xAACCDDEE);
                const copy = (nid: number) => call('sceDmacplus_driver', nid, list);
                const descriptors = memory.getPointerStream(list, 32)!;
                const attributes = 0x02009004;
                descriptors.writeUInt32(source).writeUInt32(destination).writeUInt32(list + 16).writeUInt32(attributes);
                descriptors.writeUInt32(source + 4).writeUInt32(destination + 8).writeUInt32(0).writeUInt32(attributes);
                memory.sw(destination, 0xA5A5A5A5);
                assert.equal(copy(0x3438DA0B), 0);
                assert.equal(meMemory.lwu(destination), 0x12345678);
                assert.equal(meMemory.lwu(destination + 4), 0);
                assert.equal(meMemory.lwu(destination + 8), 0xAACCDDEE);
                assert.equal(memory.lwu(destination), 0xA5A5A5A5);
                memory.getPointerStream(source, 4)!.writeUInt32(0x87654321);
                assert.equal(copy(0x282CA0D7), 0);
                assert.equal(meMemory.lwu(destination), 0x87654321);
                memory.getPointerStream(source, 4)!.writeUInt32(0x00112233);
                memory.sw(list + 24, list);
                assert.equal(copy(0x282CA0D7), SceKernelErrors.ERROR_KERNEL_DMAC_INVALID_ARGUMENT);
                assert.equal(meMemory.lwu(destination), 0x87654321);
                assert.ok(modules.findByName('sceDmacplus')?.getByNid(0x282CA0D7)?.unimplemented);
            } finally {
                emulator.stop();
            }
        });
        it(`queues transfers, handles timed waits and calls guest code on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const {threadManager} = emulator.context;
                threadManager.clock.leaveIdle();
                const thread = threadManager.create('DMA caller', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const dma = (nid: number, ...args: number[]) => call('DmacManForKernel', nid, ...args);
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                    Microtask.execute();
                };
                const source = 0x08830000, destination = source + 0x2000, code = destination + 0x2000;
                const result = code + 0x100;
                const data = Uint8Array.from({length: 4000}, (_, index) => index % 251);
                memory.writeUint8Array(source, data);
                memory.memset(destination, 0xA5, data.length + 1);
                memory.memset(result, 0xa5, 16);
                // sw a0,0(a3); sw gp,4(a3); sw a1,8(a3); sw a2,12(a3); jr ra; nop
                [0xACE40000, 0xACFC0004, 0xACE50008, 0xACE6000C, 0x03E00008, 0].forEach((word, i) => memory.sw(code + i * 4, word));

                const op = dma(allocate);
                assert.ok(op !== 0);
                assert.equal(dma(assign, op, 0x234, 0x567, 0x12345678), 0);
                assert.equal(memory.lwu(op + 48), 0x12345678);
                assert.equal(memory.lhu(op + 52), 0x6734);
                assert.equal(dma(setup, op, 0, destination, source, 0x02000000 | data.length), 0);
                state.GP = 0x76543210;
                assert.equal(dma(setCallback, op, code, result), 0);
                state.GP = 0x12345678;
                assert.equal(dma(enqueue, op | 0x80000000), 0);
                assert.equal(dma(enqueue, op), SceKernelErrors.ERROR_BUSY);
                assert.equal(dma(sync, op, 0, 0), SceKernelErrors.ERROR_BUSY);
                assert.equal(dma(free, op), SceKernelErrors.ERROR_BUSY);
                assert.equal(memory.lbu(destination), 0xA5);

                dma(sync, op, 2, 1);
                assert.ok(thread.waitingPromise);
                advance(2);
                assert.equal(thread.waitingPromise, null);
                assert.equal(state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_TIMEOUT);
                assert.equal(memory.lbu(destination), 0xA5);
                assert.equal(memory.lwu(result), 0xa5a5a5a5);

                dma(sync, op, 1, 0);
                assert.ok(thread.waitingPromise);
                advance(20);
                assert.equal(thread.waitingPromise, null);
                assert.equal(state.V0, 0);
                assert.ok(memory.readBytes(destination, data.length).every((byte, i) => byte === data[i]));
                assert.equal(memory.lbu(destination + data.length), 0xA5);
                assert.equal(memory.lwu(result), op);
                assert.equal(memory.lwu(result + 4), 0x76543210);
                assert.equal(memory.lwu(result + 8), 0);
                assert.equal(memory.lwu(result + 12), 0);
                assert.equal(state.GP, 0x12345678);

                memory.sw(result, 0);
                assert.equal(dma(sync, op, 0, 0), 0);
                assert.equal(memory.lwu(result), 0);
                assert.equal(dma(free, op), 0);
                assert.equal(dma(free, op), SceKernelErrors.ERROR_KERNEL_DMAC_INVALID_ARGUMENT);
                assert.equal(dma(allocate), op);
                assert.equal(memory.lwu(op + 48), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`validates the descriptor and repeats a fixed source through the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const {threadManager} = emulator.context;
                threadManager.clock.leaveIdle();
                const thread = threadManager.create('DMA fill', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const dma = (nid: number, ...args: number[]) => call('DmacManForKernel', nid, ...args);
                const source = 0x08830000, destination = source + 0x1000, otherDestination = destination + 0x1000;
                const length = 2048;
                memory.sw(source, 0x12345678);
                memory.memset(destination, 0xa5, length + 1);
                memory.memset(otherDestination, 0x5a, length + 1);
                const operation = dma(allocate), queued = dma(allocate);
                const invalid = SceKernelErrors.ERROR_KERNEL_DMAC_INVALID_ARGUMENT;
                assert.equal(dma(enqueue, operation), invalid);
                assert.equal(dma(setup, operation, 0, destination, 0, 0x02000010), invalid);
                assert.equal(dma(setup, operation, 0, destination, source, 0x00004010), invalid);
                assert.equal(dma(setup, operation, 0, destination, source, 0x0801B000 | length), 0);
                assert.equal(dma(enqueue, operation), 0);
                assert.equal(dma(setup, queued, 0, otherDestination, source, 0x0801B000 | length), 0);
                assert.equal(dma(enqueue, queued), 0);
                threadManager.clock.advanceMicroseconds(10);
                while (threadManager.clock.runDue()) { }
                for (let offset = 0; offset < length; offset += 4) assert.equal(memory.lwu(destination + offset), 0x12345678);
                assert.equal(memory.lbu(destination + length), 0xA5);
                assert.equal(memory.lbu(otherDestination), 0x5A);
                threadManager.clock.advanceMicroseconds(10);
                while (threadManager.clock.runDue()) { }
                assert.equal(memory.lwu(otherDestination + length - 4), 0x12345678);
                assert.equal(memory.lbu(otherDestination + length), 0x5A);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
