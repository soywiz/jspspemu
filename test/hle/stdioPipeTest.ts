import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP standard output message pipes', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`redirects stdout and stderr and waits for pipe capacity on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const writer = context.threadManager.create('stdout writer', 0, 0x20, 0x2000);
                const reader = context.threadManager.create('stdout reader', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, writer.state);
                const peer = syscallFixture(interpreted, context, reader.state).call;
                const name = 0x08830000, source = name + 32, destination = source + 32;
                const hostOutput: string[] = [];
                context.onStdout.add(value => hostOutput.push(value));
                memory.getPointerStream(name)!.writeStringz('stdio fixture');
                memory.getPointerStream(source)!.writeBytes(Uint8Array.of(0x61, 0, 0x62, 0x63, 0x64, 0x65, 0x0a));
                const stdout = call('ThreadManForUser', 0x7C0DC2A0, name, 2, 0, 4);
                const stderr = call('ThreadManForUser', 0x7C0DC2A0, name, 2, 0, 8);
                assert.equal(call('StdioForUser', 0x432D8F5C, 0x7ffffff), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT);
                assert.equal(call('StdioForUser', 0x432D8F5C, stdout), 0);
                assert.equal(call('StdioForUser', 0x6F797E03, stderr), 0);

                call('IoFileMgrForUser', 0x42EC03AC, 1, source, 7);
                assert.ok(writer.waitingPromise);
                assert.equal(peer('ThreadManForUser', 0xDF52098F, stdout, destination, 4, 0, 0), 0);
                assert.equal(memory.getPointerU8Array(destination, 4).join(), '97,0,98,99');
                assert.equal(writer.waitingPromise, null);
                assert.equal(writer.state.V0, 7);
                assert.equal(peer('ThreadManForUser', 0xDF52098F, stdout, destination, 3, 0, 0), 0);
                assert.equal(memory.getPointerU8Array(destination, 3).join(), '100,101,10');
                assert.equal(hostOutput.length, 0);

                peer('ThreadManForUser', 0x74829B76, stdout, destination, 4, 0, 0, 0);
                assert.ok(reader.waitingPromise);
                assert.equal(call('IoFileMgrForUser', 0x42EC03AC, 1, source, 7), 7);
                assert.equal(reader.waitingPromise, null);
                assert.equal(memory.getPointerU8Array(destination, 4).join(), '97,0,98,99');
                assert.equal(peer('ThreadManForUser', 0xDF52098F, stdout, destination, 3, 0, 0), 0);
                assert.equal(memory.getPointerU8Array(destination, 3).join(), '100,101,10');

                assert.equal(call('IoFileMgrForUser', 0x42EC03AC, 2, source + 4, 3), 3);
                assert.equal(peer('ThreadManForUser', 0xDF52098F, stderr, destination, 3, 0, 0), 0);
                assert.equal(memory.getPointerU8Array(destination, 3).join(), '100,101,10');
                assert.equal(hostOutput.length, 0);
                assert.equal(call('ThreadManForUser', 0xF0B7DA1C, stderr), 0);
                assert.equal(call('IoFileMgrForUser', 0x42EC03AC, 2, source, 1), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_MESSAGE_PIPE);

                assert.equal(call('StdioForUser', 0x432D8F5C, -1), 0);
                assert.equal(call('IoFileMgrForUser', 0x42EC03AC, 1, source + 4, 3), 0);
                assert.equal(hostOutput.join(''), 'de\n');
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`formats kernel stdout and routes it to the registered pipe on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const resumeScheduler = context.threadManager.pauseForSnapshot();
            try {
                const writer = context.threadManager.create('Kernel printf', 0, 0x20, 0x2000);
                const reader = context.threadManager.create('Kernel printf reader', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, context, writer.state);
                const peer = syscallFixture(interpreted, context, reader.state).call;
                const library = 'StdioForKernel', print = 0xCAB439DF;
                const format = 0x08830000, source = format + 0x100, output = source + 0x100;
                const hostOutput: string[] = [];
                context.onStdout.add(value => hostOutput.push(value));
                memory.getPointerStream(source)!.writeStringz('text');
                memory.getPointerStream(format)!.writeStringz('%s:%04x:%d,%d,%d,%d,%d,%d\n');
                const message = 'text:002a:-1,2,3,4,5,6\n';

                assert.equal(call(library, 0xA6BAB2E9), 1);
                assert.equal(call(library, print, 0), 0xffffffff);
                state.SP -= 16;
                memory.sw(state.SP, 6);
                assert.equal(call(library, print, format, source, 0x2a, -1, 2, 3, 4, 5), message.length);
                assert.equal(hostOutput.join(''), message.replace('\n', '\r\n'));

                memory.getPointerStream(format)!.writeStringz('%s\n');
                for (const capacity of [4, 0]) {
                    const pipe = call('ThreadManForUser', 0x7C0DC2A0, source, 2, 0, capacity);
                    assert.equal(call('StdioForUser', 0x432D8F5C, pipe), 0);
                    call(library, print, format, source);
                    assert.ok(writer.waitingPromise);
                    assert.equal(peer('ThreadManForUser', 0xDF52098F, pipe, output, 4, 0, 0), 0);
                    assert.equal(memory.getPointerStream(output, 4)!.readString(4), 'text');
                    assert.equal(peer('ThreadManForUser', 0xDF52098F, pipe, output, 2, 0, 0), 0);
                    assert.equal(memory.getPointerStream(output, 2)!.readString(2), '\r\n');
                    assert.equal(writer.waitingPromise, null);
                    assert.equal(writer.state.V0, 5);
                    assert.equal(hostOutput.length, 1);
                    assert.equal(call('ThreadManForUser', 0xF0B7DA1C, pipe), 0);
                }
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
