import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {NetManager, type AdhocEndpoint} from '../../src/hle/manager/net';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';
import {CpuBreakException} from '../../src/global/utils';
import type {Thread, ThreadManager} from '../../src/hle/manager/thread';

function drainControlEvents(manager: ThreadManager, eventThread?: Thread) {
    const worker = eventThread ?? manager.threads.elements.find(thread => thread.name === 'SceNetAdhocctl');
    assert.ok(worker, 'Ad Hoc Control has its own guest thread');
    for (let step = 0; step < 32 && worker?.running; step++) {
        try { worker.runStep(); }
        catch (error) { if (!CpuBreakException.is(error)) throw error; }
    }
    assert.ok(worker && !worker.running, 'Ad Hoc Control drains its ready callbacks');
    return worker!;
}

describe('PSP ad hoc control driver imports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        const interpreted = backend === 'interpreter';
        it(`returns from a nested guest import in an Ad Hoc control handler on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                clock.leaveIdle();
                const thread = threadManager.create('Ad Hoc handler caller', 0, 0x20, 0x2000);
                const {memory, call, modules, state} = syscallFixture(interpreted, emulator.context, thread.state);
                const library = 'sceNetAdhocctl';
                const product = 0x08830000, group = product + 16, result = product + 32;
                const handler = product + 0x100, timeStub = product + 0x180;
                const kernel = modules.getByName('ThreadManForUser');
                const syscall = (nid: number) => state.syscallManager.register(kernel.getByNid(nid));
                const timeSyscall = syscall(0x82BC5777);
                memory.memset(product, 0, 16);
                memory.getPointerStream(group, 8)!.writeStringz('CALLBK');
                memory.memset(result, 0, 20);
                const assembler = new MipsAssembler();
                const resultOffset = result & 0xffff;
                const loadResultBase = `lui $t1, ${result >>> 16}`;
                assembler.assembleToMemory(memory, timeStub, ['jr $ra', `syscall ${timeSyscall}`]);
                assembler.assembleToMemory(memory, handler, [
                    'addiu $sp, $sp, -16',
                    'sw $ra, 12($sp)',
                    loadResultBase,
                    `sw $a0, ${resultOffset}($t1)`,
                    `sw $gp, ${resultOffset + 8}($t1)`,
                    `jal 0x${timeStub.toString(16)}`,
                    'nop',
                    loadResultBase,
                    `sw $v0, ${resultOffset + 4}($t1)`,
                    `syscall ${syscall(0x293B45B8)}`,
                    loadResultBase,
                    `sw $v0, ${resultOffset + 12}($t1)`,
                    `syscall ${syscall(0x94AA61EE)}`,
                    loadResultBase,
                    `sw $v0, ${resultOffset + 16}($t1)`,
                    'lw $ra, 12($sp)',
                    'jr $ra',
                    'addiu $sp, $sp, 16',
                ]);

                assert.equal(call(library, 0xE26F226E, 0x2000, 0x30, product), 0);
                state.GP = product;
                assert.equal(call(library, 0x20B317A0, handler, 0), 0);
                state.GP = product + 64;
                assert.equal(call(library, 0xEC0635C1, group), 0);
                clock.advanceMicroseconds(1200000);
                while (clock.runDue()) { }
                const worker = drainControlEvents(threadManager);
                assert.equal(memory.lwu(result), 1);
                assert.ok(memory.lwu(result + 4) >= 1200000);
                assert.equal(memory.lwu(result + 8), product);
                assert.equal(memory.lwu(result + 12), worker.id);
                assert.equal(memory.lwu(result + 16), 0x30);
                assert.ok(worker.id > 0);
                assert.equal(worker.stackPartition.size, 0x2000);
                assert.equal(state.GP, product + 64);
                assert.equal(call(library, 0x9D689E13), 0);
                assert.equal(threadManager.threadUids.get(worker.id), undefined);
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`restores a waiting Ad Hoc control handler and delivers the next handler in order on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager: manager} = emulator.context;
            const resume = manager.pauseForSnapshot();
            try {
                emulator.context.symbolLookup = {getSymbolAt: () => null};
                manager.clock.leaveIdle();
                let caller = manager.create('Ad Hoc control test caller', 0, 0x20, 0x2000);
                caller.id = manager.threadUids.allocate(caller);
                let {memory, call, modules, state} = syscallFixture(interpreted, emulator.context, caller.state);
                const control = 'sceNetAdhocctl', kernel = 'ThreadManForUser';
                const product = 0x08830000, observed = product + 32, first = product + 0x100, second = first + 0x80;
                memory.memset(product, 0, 64);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                const name = product + 16;
                memory.getPointerStream(name, 16)!.writeStringz('AdHocWait');
                const semaphore = call(kernel, 0xD6DA4BA1, name, 0, 0, 1);
                const syscall = (library: string, nid: number) => state.syscallManager.register(modules.getByName(library).getByNid(nid));
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, first, [
                    'addiu $sp, $sp, -16', 'sw $s0, 0($sp)', 'addu $s0, $a2, $zero',
                    'sw $a0, 0($s0)', `li $a0, ${semaphore}`, 'li $a1, 1', 'li $a2, 0',
                    `syscall ${syscall(kernel, 0x4E3A1105)}`, 'sw $v0, 4($s0)',
                    'li $t0, 1', 'sw $t0, 8($s0)', 'lw $s0, 0($sp)', 'jr $ra', 'addiu $sp, $sp, 16',
                ]);
                assembler.assembleToMemory(memory, second, [
                    'addiu $sp, $sp, -16', 'sw $s0, 0($sp)', 'addu $s0, $a2, $zero',
                    'lw $t0, 8($s0)', 'sw $t0, 12($s0)', 'sw $a0, 16($s0)',
                    `syscall ${syscall(control, 0x9D689E13)}`, 'sw $v0, 20($s0)',
                    'lw $s0, 0($sp)', 'jr $ra', 'addiu $sp, $sp, 16',
                ]);
                assert.equal(call(control, 0xE26F226E, 0x1800, 0x30, product), 0);
                assert.equal(call(control, 0x20B317A0, first, observed), 0);
                assert.equal(call(control, 0x20B317A0, second, observed), 1);
                assert.equal(call(control, 0x34401D65), 0);
                manager.clock.advanceMicroseconds(150000);
                while (manager.clock.runDue()) { }
                let worker = drainControlEvents(manager);
                assert.ok(worker.waitingPromise);
                assert.equal(memory.lwu(observed), 2);
                assert.equal(memory.lwu(observed + 16), 0);
                const workerId = worker.id;
                await emulator.saveState();
                const complete = () => {
                    assert.equal(call(kernel, 0x3F53E640, semaphore, 1), 0);
                    drainControlEvents(manager, worker);
                    assert.equal(memory.getPointerU32Array(observed, 24).join(), '2,0,1,1,2,0');
                    assert.equal(manager.threadUids.get(workerId), undefined);
                    assert.equal(call(control, 0x75ECD386, observed), SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED);
                };
                complete();

                await emulator.loadState();
                caller = manager.threadUids.get(caller.id)!;
                ({memory, call} = syscallFixture(interpreted, emulator.context, caller.state));
                worker = manager.threadUids.get(workerId)!;
                assert.ok(worker.waitingPromise);
                assert.equal(memory.lwu(observed + 16), 0);
                complete();
            } finally {
                resume();
                emulator.stop();
            }
        });

        it(`reads only the eight-byte group field through Create and Connect on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {netManager, threadManager} = emulator.context;
            const resume = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                const thread = threadManager.create('Ad Hoc group field', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const lib = 'sceNetAdhocctl';
                const product = 0x08830000, group = product + 16;
                const groupName = new TextEncoder().encode('GameShar\x01\0');
                for (const nid of [0x0AD043ED, 0xEC0635C1]) {
                    assert.equal(call(lib, 0xE26F226E, 0x2000, 0x20, product), 0);
                    memory.writeUint8Array(group, new TextEncoder().encode('GameSha!\0'));
                    assert.equal(call(lib, nid, group), SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT);
                    memory.writeUint8Array(group, groupName);
                    assert.equal(call(lib, nid, group), 0);
                    threadManager.clock.advanceMicroseconds(4200000);
                    while (threadManager.clock.runDue()) { }
                    assert.equal(netManager.adhocGroup, 'GameShar');
                    assert.equal(memory.lbu(group + 8), 1);
                    assert.equal(call(lib, 0x9D689E13), 0);
                }
            } finally {
                resume();
                emulator.stop();
            }
        });
        it(`looks up WLAN game mode peers and shares drop settings through the driver on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {netManager, threadManager} = emulator.context;
                const thread = threadManager.create('WLAN driver', 0, 0x20, 0x2000);
                const {memory, call, modules} = syscallFixture(interpreted, emulator.context, thread.state);
                modules.getByName('sceNetAdhocctl');
                const session = emulator.context.adhocControl!.gameModeData;
                const driver = (nid: number, ...args: number[]) => call('sceWlanDrv_driver', nid, ...args);
                const info = 0x08830000, macAddress = info + 0x10;
                const peer = Uint8Array.of(0x02, 0x11, 0x22, 0x33, 0x44, 0x55);
                memory.writeUint8Array(macAddress, peer);
                assert.equal(driver(0x7C0EC2A9), 0);
                assert.equal(driver(0xED79DCD4, macAddress), 0xffffffff);
                session.start([netManager.mac, peer]);
                assert.equal(driver(0x7C0EC2A9), 1);
                assert.equal(call('sceWlanDrv_lib', 0x5E7C8D94), 1);
                assert.equal(driver(0xED79DCD4, macAddress), 1);
                assert.equal(call('sceWlanDrv_lib', 0x5ED4049A, macAddress), 1);
                assert.equal(driver(0xED79DCD4, 0), 0xffffffff);
                session.stop();
                assert.equal(driver(0x7C0EC2A9), 0);

                assert.equal(driver(0x325F7172, 20, 450), 0);
                assert.equal(call('sceNetIfhandle', 0xC80181A2, info, info + 4), 0);
                assert.equal(memory.lwu(info), 20);
                assert.equal(memory.lwu(info + 4), 450);
                assert.equal(call('sceNetIfhandle', 0xFD8585E1, 80, 700), 0);
                assert.equal(call('sceWlanDrv_lib', 0x44A99F9D, info, 0), 0);
                assert.equal(memory.lwu(info), 80);
                assert.equal(memory.lwu(info + 4), 450);
                assert.equal(driver(0xB6A9700D, 0, info + 4), 0);
                assert.equal(memory.lwu(info + 4), 700);

                const resume = threadManager.pauseForSnapshot();
                try {
                    threadManager.clock.leaveIdle();
                    assert.equal(driver(0x325F7172, 0, 0), 0);
                    assert.equal(driver(0x2519EAA7), 0);
                    assert.equal(driver(0x325F7172, 50, 500), 0);
                    assert.equal(driver(0x2519EAA7), 1);
                    threadManager.clock.advanceMicroseconds(499000);
                    assert.equal(call('sceWlanDrv_lib', 0xFBD385FB), 1);
                    threadManager.clock.advanceMicroseconds(2000);
                    assert.equal(driver(0x2519EAA7), 0);
                    assert.equal(driver(0x325F7172, 100, 500), 0);
                    assert.equal(driver(0xFBD385FB), 1);
                    assert.equal(call('sceNetIfhandle', 0xFD8585E1, 0, 0), 0);
                    assert.equal(driver(0x2519EAA7), 0);
                } finally {
                    resume();
                }
            } finally {
                emulator.stop();
            }
        });

        it(`exchanges Game Mode frames and honors WLAN packet loss on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            const endpoints = new Set<AdhocEndpoint>();
            NetManager.adhocFactory = endpoint => {
                endpoints.add(endpoint);
                return {
                    scan: () => () => {}, watch: () => () => {}, join() {},
                    send(packet) {
                        for (const peer of endpoints) {
                            if (peer !== endpoint) peer.packet({...packet, payload: packet.payload.slice()});
                        }
                    },
                    close() { endpoints.delete(endpoint); },
                };
            };
            const consoles = [new Emulator(), new Emulator()];
            const resume: (() => void)[] = [];
            try {
                const [host, client] = consoles.map(emulator => {
                    emulator.cpuConfig.backend = backend;
                    emulator.start();
                    const {netManager, threadManager} = emulator.context;
                    resume.push(threadManager.pauseForSnapshot());
                    threadManager.clock.leaveIdle();
                    const thread = threadManager.create('WLAN Game Mode', 0, 0x20, 0x2000);
                    const {memory, call, modules} = syscallFixture(interpreted, emulator.context, thread.state);
                    modules.getByName('sceNetAdhocctl');
                    return {clock: threadManager.clock, netManager, memory, call, game: emulator.context.adhocControl!.gameModeData};
                });
                const data = 0x08830000, received = data + 0x100, info = data + 0x200;
                const driver = 'sceWlanDrv_driver', library = 'sceWlanDrv_lib';
                const send = 0xEEC2F8AB, receive = 0x04DBA413;
                const unavailable = 0x80410D14;
                assert.equal(host.call(driver, send, 0, data, 4), unavailable);
                assert.equal(client.call(driver, receive, 0, received, 8, info), unavailable);
                const roster = [host.netManager.mac, client.netManager.mac];
                const group = {group: 'WLAN', bssid: roster[0], channel: 1, mode: 1};
                for (const peer of [host, client]) {
                    peer.netManager.joinAdhocGroup(group.group, group, false);
                    peer.game.start(roster);
                }
                client.memory.sw(info, 16);
                client.memory.memset(received, 0xa5, 9);
                assert.equal(client.call(driver, receive, 0, received, 8, info), 0);
                assert.equal(client.memory.lwu(info + 4), 0);
                assert.equal(client.memory.lwu(received), 0);
                assert.equal(client.memory.lbu(received + 8), 0xa5);
                assert.equal(client.call(driver, receive, 2, received, 8, info), SceKernelErrors.ERROR_WLAN_BAD_PARAMS);
                assert.equal(host.call(driver, send, 0, data, 257), SceKernelErrors.ERROR_WLAN_BAD_PARAMS);

                host.memory.sw(data, 0x76543210);
                assert.equal(host.call(driver, send, 0, data, 4), 0);
                // One slot samples the outgoing image and the next delivers it to the other console.
                client.clock.advanceMicroseconds(42000);
                const transmit = () => {
                    for (let slot = 0; slot < 2; slot++) {
                        host.clock.advanceMicroseconds(13300);
                        while (host.clock.runDue()) { }
                    }
                };
                transmit();
                assert.equal(client.call(library, 0xA447103A, 0, received, 8, info), 0);
                assert.equal(client.memory.lwu(received), 0x76543210);
                assert.equal(client.memory.lwu(received + 4), 0);
                assert.equal(client.memory.lbu(received + 8), 0xa5);
                assert.equal(client.memory.lwu(info), 16);
                assert.equal(client.memory.lwu(info + 4), 1);
                assert.ok(client.memory.lwu(info + 8) >= 42000);
                assert.equal(client.call(driver, receive, 0, received, 4, 0), 0);

                let timestamp = client.memory.lwu(info + 8);
                const sendAndReceive = (value: number, expected: number, delivered: boolean) => {
                    host.memory.sw(data, value);
                    assert.equal(host.call(driver, send, 0, data, 4), 0);
                    client.clock.advanceMicroseconds(26600);
                    transmit();
                    assert.equal(client.call(driver, receive, 0, received, 4, info), 0);
                    const receivedAt = client.memory.lwu(info + 8);
                    if (delivered) assert.ok(receivedAt > timestamp);
                    else assert.equal(receivedAt, timestamp);
                    timestamp = receivedAt;
                    assert.equal(client.memory.lwu(received), expected);
                };
                assert.equal(client.call(driver, 0x325F7172, 100, 0), 0);
                sendAndReceive(0x23456789, 0x76543210, false);
                assert.equal(client.call(driver, 0x325F7172, 0, 0), 0);
                assert.equal(host.call('sceNetIfhandle', 0xFD8585E1, 100, 0), 0);
                sendAndReceive(0x13572468, 0x76543210, false);
                assert.equal(host.call('sceNetIfhandle', 0xFD8585E1, 0, 0), 0);
                sendAndReceive(0xabcd1234, 0xabcd1234, true);
                client.game.stop();
                assert.equal(client.call(driver, receive, 0, received, 8, info), unavailable);
            } finally {
                consoles.forEach(emulator => emulator.stop());
                resume.forEach(restore => restore());
                NetManager.adhocFactory = factory;
            }
        });

        it(`delivers discovery and wake events to registered guest handlers on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            let nearby: (() => void) | undefined, watches = 0, cancelled = 0;
            NetManager.adhocFactory = () => ({
                scan: () => () => {},
                watch: (group, available) => {
                    assert.equal(group, 'CARDS');
                    nearby = () => available(false);
                    watches++;
                    return () => { nearby = undefined; cancelled++; };
                },
                join() {}, send() {}, close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                const thread = threadManager.create('adhoc notifications', 0, 0x20, 0x2000);
                const {memory, call, modules} = syscallFixture(interpreted, emulator.context, thread.state);
                const user = (nid: number, ...args: number[]) => call('sceNetAdhocctl', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('sceNetAdhocctl_lib', nid, ...args);
                const power = (nid: number) => call('scePower', nid);
                const code = 0x08830000, product = code + 128, group = product + 24;
                const userEvents = group + 16, kernelEvents = userEvents + 16, state = kernelEvents + 16;
                // sw a0,0(a2); sw a1,4(a2); lw t0,8(a2); addiu t0,t0,1; sw t0,8(a2); jr ra; nop
                [0xacc40000, 0xacc50004, 0x8cc80008, 0x25080001, 0xacc80008, 0x03e00008, 0]
                    .forEach((word, index) => memory.sw(code + index * 4, word));
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                    drainControlEvents(threadManager);
                };
                const getState = () => {
                    assert.equal(user(0x75ECD386, state), 0);
                    return memory.lwu(state);
                };
                assert.equal(kernel(0xF6057CC4, group), SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED);
                assert.equal(kernel(0x1572422C), SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED);
                memory.sw(product, 0);
                memory.getPointerStream(product + 4)!.writeStringz('TEST00001');
                memory.getPointerStream(group)!.writeStringz('CARDS');
                assert.equal(user(0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(user(0x20B317A0, code, userEvents), 0);
                assert.equal(kernel(0xF8BABD85, code, kernelEvents), 1);
                assert.ok(modules.getByName('sceNetAdhocctl').getByNid(0xF8BABD85)?.unimplemented);
                assert.equal(kernel(0xF6057CC4, group), 0);
                assert.equal(kernel(0x1A2B6D03, group), SceKernelErrors.ERROR_NET_ADHOCCTL_BUSY);
                advance(5000);
                assert.equal(getState(), 4);
                assert.equal(memory.getPointerU32Array(kernelEvents, 12).join(), '5,1,1');
                assert.equal(memory.lwu(userEvents + 8), 0);
                assert.ok(nearby);
                nearby!();
                advance(5000);
                assert.equal(getState(), 0);
                assert.equal(memory.getPointerU32Array(kernelEvents, 12).join(), '6,0,2');
                assert.equal(memory.getPointerU32Array(userEvents, 12).join(), '6,0,1');

                assert.equal(kernel(0x1A2B6D03, group), 0);
                advance(5000);
                assert.equal(getState(), 5);
                assert.equal(memory.getPointerU32Array(kernelEvents, 12).join(), '5,1,3');
                assert.equal(kernel(0x1572422C), 0);
                assert.equal(power(0x7FA406DD), 1);
                advance(20000);
                advance(20000);
                assert.equal(emulator.isPowerSuspended, true);
                nearby!();
                assert.equal(emulator.isPowerSuspended, false);
                advance(5000);
                assert.equal(getState(), 0);
                assert.equal(power(0x0074EF9B), 1);
                assert.equal(memory.getPointerU32Array(kernelEvents, 12).join(), '7,0,4');
                assert.equal(memory.getPointerU32Array(userEvents, 12).join(), '7,0,2');
                assert.equal(watches, 2);
                assert.equal(cancelled, 2);

                assert.equal(kernel(0xF6057CC4, group), 0);
                advance(5000);
                const oldWatch = nearby!;
                assert.equal(user(0x34401D65), 0);
                assert.equal(nearby, undefined);
                advance(110000);
                assert.equal(kernel(0xF6057CC4, group), 0);
                advance(5000);
                oldWatch();
                advance(5000);
                assert.equal(getState(), 4);
                assert.equal(user(0x34401D65), 0);
                advance(110000);

                assert.equal(kernel(0x1A2B6D03, group), 0);
                advance(5000);
                assert.equal(kernel(0x1572422C), 0);
                // A beacon can arrive before the queued power request reaches sleep.
                nearby!();
                advance(5000);
                assert.equal(getState(), 0);
                advance(20000);
                advance(20000);
                assert.equal(emulator.isPowerSuspended, false);
                assert.equal(power(0x0074EF9B), 2);

                assert.equal(kernel(0x1C679240, 1), 0);
                assert.equal(kernel(0x1C679240, 1), SceKernelErrors.ERROR_NET_ADHOCCTL_HANDLER_NOT_FOUND);
                assert.equal(user(0x6402490B, 0), 0);
                assert.equal(user(0x9D689E13), 0);
                assert.equal(watches, 5);
                assert.equal(cancelled, 5);
            } finally {
                emulator.stop();
                resumeScheduler();
                NetManager.adhocFactory = factory;
            }
        });

        it(`checks the caller's remaining stack before accessing discovery on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const thread = context.threadManager.create('Ad hoc discovery stack', 0, 0x20, 0x2000);
                const {memory, state, call} = syscallFixture(interpreted, context, thread.state);
                const invoke = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const params = 0x08830000, product = params + 32;
                memory.sw(params, 0);
                memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                memory.sw(params + 12, 10);
                memory.sw(params + 16, -1);
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);

                const base = thread.stackPartition.low;
                const init = 0x941B3877, status = 0x944DDBC6, update = 0x52DE1B97;
                const stop = 0xF7D13214, term = 0xA2246614, suspend = 0xA423A21B;
                const error = SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
                const outsideThread = syscallFixture(interpreted, context, state.clone());
                assert.equal(outsideThread.call('sceNetAdhocDiscover', status), error);
                state.SP = base + 0xfd0;
                assert.equal(invoke(init, 0), error);
                assert.equal(invoke(init, params), error);
                state.SP = base + 0xfe0;
                assert.equal(invoke(init, params), 0);
                for (const nid of [status, update, stop, term, suspend]) assert.equal(invoke(nid), error);
                assert.equal(memory.lwu(params + 16), 0xffffffff);
                state.SP = base + 0xff0;
                assert.equal(invoke(status), 1);
                assert.equal(invoke(term), 0x80411301);
                assert.equal(invoke(suspend), 0x80411303);
                assert.equal(invoke(stop), 0);
                assert.equal(invoke(update), 0);
                assert.equal(invoke(status), 2);
                assert.equal(memory.lwu(params + 16), 1);
                assert.equal(invoke(term), 0);
                assert.equal(invoke(status), 0);
            } finally {
                emulator.stop();
            }
        });

        it(`observes a peer for one beacon before reporting discovery success on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {netManager, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Ad hoc discovery beacon', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const product = 0x08830000, params = product + 32;
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                memory.sw(params, 0);
                memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                memory.sw(params + 12, 10);
                memory.sw(params + 16, -1);
                netManager.watchAdhocDiscovery = (_group, available) => {
                    available(true);
                    return () => {};
                };
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const update = 0x52DE1B97, status = 0x944DDBC6;
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(discover(0x941B3877, params), 0);
                assert.equal(discover(update), 0);
                advance(4_010_000);
                assert.equal(discover(update), 0);
                advance(1_200_000);

                const peer = {mac: Uint8Array.of(2, 1, 2, 3, 4, 5), nickname: 'Remote'};
                netManager.adhocPeers = [peer];
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 1);
                assert.equal(memory.lwu(params + 16), 0xffffffff);
                advance(90000);
                // A short-lived peer must never complete the guest search.
                netManager.adhocPeers = [];
                assert.equal(discover(update), 0);
                netManager.adhocPeers = [peer];
                assert.equal(discover(update), 0);
                advance(90000);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 1);
                advance(15000);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 2);
                assert.equal(memory.lwu(params + 16), 0);
            } finally {
                emulator.stop();
                resume();
            }
        });

        it(`reports radio loss to an active discovery on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            let cancelled = 0;
            NetManager.adhocFactory = () => ({
                scan: () => () => {},
                watch: () => () => { cancelled++; },
                join() {}, send() {}, close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Ad hoc discovery radio loss', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const setSwitch = (on: number) => call('sceSyscon_driver', 0x0B51E34D, on);
                const product = 0x08830000, params = product + 32;
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                memory.sw(params, 0);
                memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                memory.sw(params + 12, 10);
                memory.sw(params + 16, -1);
                const update = 0x52DE1B97, status = 0x944DDBC6;
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(discover(0x941B3877, params), 0);
                assert.equal(discover(update), 0);
                clock.advanceMicroseconds(5000);
                while (clock.runDue()) { }
                assert.equal(discover(status), 1);
                assert.equal(setSwitch(0), 0xffffffff);
                assert.equal(cancelled, 1);
                assert.equal(setSwitch(1), 0);
                assert.equal(discover(status), 1);
                assert.equal(memory.lwu(params + 16), 0xffffffff);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 2);
                assert.equal(memory.lwu(params + 16), SceKernelErrors.ERROR_NET_ADHOCCTL_WLAN_SWITCH_OFF);
                assert.equal(discover(0xA2246614), 0);
                assert.equal(discover(0x941B3877, params), 0);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 1);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = factory;
            }
        });

        it(`completes discovery when its control session closes on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            let wake: ((host: boolean) => void) | undefined;
            let cancelled = 0;
            NetManager.adhocFactory = () => ({
                scan: () => () => {},
                watch: (_group, available) => {
                    wake = available;
                    return () => { cancelled++; };
                },
                join() {}, send() {}, close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Ad hoc control shutdown', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const ctl = (nid: number, ...args: number[]) => call('sceNetAdhocctl', nid, ...args);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const product = 0x08830000, params = product + 32, state = params + 32;
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                memory.sw(params, 0);
                memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                memory.sw(params + 12, 10);
                memory.sw(params + 16, -1);
                const init = 0x941B3877, update = 0x52DE1B97, status = 0x944DDBC6;
                assert.equal(ctl(0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(discover(init, params), 0);
                assert.equal(discover(update), 0);
                clock.advanceMicroseconds(5000);
                while (clock.runDue()) { }
                assert.equal(discover(status), 1);
                assert.ok(wake);

                assert.equal(ctl(0x9D689E13), 0);
                assert.equal(cancelled, 1);
                assert.equal(discover(status), 1);
                assert.equal(memory.lwu(params + 16), 0xffffffff);
                assert.equal(ctl(0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(ctl(0xEC0635C1, 0), 0);
                wake!(true);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 2);
                assert.equal(memory.lwu(params + 16), SceKernelErrors.ERROR_NET_ADHOCCTL_NOT_INITIALIZED);
                assert.equal(discover(0xA2246614), 0);
                clock.advanceMicroseconds(1_200_000);
                while (clock.runDue()) { }
                assert.equal(ctl(0x75ECD386, state), 0);
                assert.equal(memory.lwu(state), 1);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = factory;
            }
        });

        it(`reports a rejected discovery group when the control call fails on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Ad hoc discovery create error', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const product = 0x08830000, params = product + 32;
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                memory.sw(params, 0);
                memory.getPointerStream(params + 4, 8)!.writeStringz('BAD-NET');
                memory.sw(params + 12, 10);
                memory.sw(params + 16, -1);
                let cancelled = 0;
                context.netManager.watchAdhocDiscovery = (_group, available) => {
                    available(true);
                    return () => { cancelled++; };
                };
                const update = 0x52DE1B97, status = 0x944DDBC6;
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(discover(0x941B3877, params), 0);
                assert.equal(discover(update), 0);
                assert.equal(memory.lwu(params + 16), 0xffffffff);
                clock.advanceMicroseconds(4_010_000);
                while (clock.runDue()) { }
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 2);
                assert.equal(memory.lwu(params + 16), SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT);
                assert.equal(cancelled, 1);
                assert.equal(discover(0xA2246614), 0);
            } finally {
                emulator.stop();
                resume();
            }
        });

        it(`restarts an unfinished discovery after network shutdown on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            const watches: ((host: boolean) => void)[] = [];
            let cancelled = 0;
            NetManager.adhocFactory = () => ({
                scan: () => () => {},
                watch: (_group, available) => {
                    watches.push(available);
                    return () => { cancelled++; };
                },
                join() {}, send() {}, close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Ad hoc discovery restart', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const product = 0x08830000, first = product + 32, second = first + 32;
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                for (const params of [first, second]) {
                    memory.sw(params, 1);
                    memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                    memory.sw(params + 12, 1);
                    memory.sw(params + 16, -1);
                }
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const start = () => {
                    assert.equal(call('sceNet', 0x39AF39A6, 0x20000, 32, 0x1000, 32, 0x1000), 0);
                    assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);
                };
                const update = 0x52DE1B97, status = 0x944DDBC6;
                start();
                assert.equal(discover(0x941B3877, first), 0);
                assert.equal(discover(update), 0);
                advance(5000);
                assert.equal(discover(status), 1);
                assert.equal(watches.length, 1);
                assert.equal(call('sceNet', 0x281928A9), 0);
                assert.equal(cancelled, 1);
                assert.equal(discover(status), 0);
                assert.equal(memory.lwu(first + 16), 0xffffffff);
                assert.equal(discover(0xA423A21B), 0x80411303);

                start();
                assert.equal(discover(0x941B3877, second), 0);
                assert.equal(discover(update), 0);
                advance(5000);
                assert.equal(watches.length, 2);
                watches[0](true);
                advance(5_000_000);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 1);
                assert.equal(memory.lwu(second + 16), 0xffffffff);
                assert.equal(discover(0xF7D13214), 0);
                assert.equal(discover(update), 0);
                advance(120000);
                assert.equal(discover(update), 0);
                assert.equal(discover(update), 0);
                assert.equal(discover(status), 2);
                assert.equal(memory.lwu(second + 16), 1);
                assert.equal(memory.lwu(first + 16), 0xffffffff);
                assert.equal(cancelled, 2);
            } finally {
                emulator.stop();
                resume();
                NetManager.adhocFactory = factory;
            }
        });

        it(`allows one public suspend request after wireless discovery has ended on the ${backend}`, () => {
            const factory = NetManager.adhocFactory;
            let nearby: (() => void) | undefined;
            NetManager.adhocFactory = () => ({
                scan: () => () => {},
                watch: (_group, available) => {
                    nearby = () => available(true);
                    return () => { nearby = undefined; };
                },
                join() {}, send() {}, close() {},
            });
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('Adhoc discovery suspend', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, context, thread.state);
                const discover = (nid: number, ...args: number[]) => call('sceNetAdhocDiscover', nid, ...args);
                const advance = (microseconds: number) => {
                    clock.advanceMicroseconds(microseconds);
                    while (clock.runDue()) { }
                };
                const params = 0x08830000, product = params + 32;
                const update = 0x52DE1B97, suspend = 0xA423A21B, cannotSuspend = 0x80411303;
                memory.sw(params, 1);
                memory.getPointerStream(params + 4, 8)!.writeStringz('CARDS');
                memory.sw(params + 12, 1);
                memory.sw(params + 16, -1);
                memory.sw(product, 0);
                memory.getPointerStream(product + 4, 12)!.writeStringz('TEST00001');
                assert.equal(call('sceNetAdhocctl', 0xE26F226E, 0x1800, 0x20, product), 0);
                assert.equal(discover(0x941B3877, params), 0);
                assert.equal(discover(update), 0);
                advance(5000);
                assert.equal(discover(suspend), cannotSuspend);
                if (!nearby) throw new Error('No matching discovery watch');
                nearby();
                advance(4_005_000);
                assert.equal(discover(update), 0);
                advance(1_200_000);
                assert.equal(discover(update), 0);
                advance(10000);
                advance(100000);
                assert.equal(discover(update), 0);
                assert.equal(discover(update), 0);
                assert.equal(memory.lwu(params + 16), 2);
                assert.equal(discover(0x944DDBC6), 2);
                assert.equal(discover(suspend), cannotSuspend);
                assert.equal(discover(0xA2246614), 0);
                assert.equal(discover(suspend), 0);
                assert.equal(discover(suspend), cannotSuspend);
                advance(20000);
                advance(20000);
                assert.equal(emulator.isPowerSuspended, true);
                emulator.pressPowerSwitch();
                advance(20000);
                assert.equal(emulator.isPowerSuspended, false);
            } finally {
                emulator.stop();
                resumeScheduler();
                NetManager.adhocFactory = factory;
            }
        });
    }
});
