import {Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {sceUsbGps} from '../../src/hle/module/sceUsbGps';
import {sceUtility} from '../../src/hle/module/sceUtility';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('USB GPS', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`configures and restarts the live GPS receiver through guest imports on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context, gps} = emulator;
                const {state} = context.threadManager.create('GPS receiver settings', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, state);
                const gpsCall = (nid: number, ...args: number[]) => call('sceUsbGps', nid, ...args);
                const driver = (nid: number, ...args: number[]) => call('sceUsbGps_driver', nid, ...args);
                const location = 0x08830000, mode = location + 5, position = location + 16;
                let token = 0;
                gps.onRequest = request => { token = request ?? 0; };
                const fix = {timestamp: Date.UTC(2026, 11, 27), latitude: 40.5, longitude: -3.75, speed: 0, heading: 120, accuracy: 10};
                const readLatitude = () => {
                    assert.equal(gpsCall(0x934EC2B2, position, 0), 0);
                    return memory.readFloat32(position + 24);
                };
                assert.equal(gpsCall(0x9F267D34), 0);
                memory.sw(location + 4, 0xA5A5A5A5);
                assert.equal(gpsCall(0x54D26AA4, location), 0);
                assert.equal(memory.lwu(location), 0);
                assert.equal(memory.lwu(location + 4), 0xA5A5A5A5);
                assert.equal(driver(0x268F95CA, 2), 0);
                assert.equal(gpsCall(0x54D26AA4, location), 0);
                assert.equal(memory.lwu(location), 2);
                assert.equal(gpsCall(0x268F95CA, 3), 0x80244007);
                assert.equal(driver(0x54D26AA4, location), 0);
                assert.equal(memory.lwu(location), 2);
                assert.equal(gpsCall(0x54D26AA4, location + 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(gpsCall(0x69E4AAA8), 0x802440FF);

                assert.equal(driver(0xA8ED0BC2, 1), 0);
                assert.equal(gpsCall(0x5881C826, mode), 0);
                assert.equal(memory.lwu(location + 4), 0xA5A501A5);
                gps.receive({token, fix});
                assert.equal(readLatitude(), fix.latitude);
                gps.receive({token, fix: {...fix, latitude: 40.50003, timestamp: fix.timestamp + 1000, heading: 240}});
                assert.equal(readLatitude(), fix.latitude);
                assert.equal(memory.readFloat32(position + 44), 120);
                gps.receive({token, fix: {...fix, latitude: 40.50004, timestamp: fix.timestamp + 2000, speed: 3}});
                assert.equal(readLatitude(), Math.fround(40.50004));
                gps.receive({token, fix: {...fix, latitude: 40.501, timestamp: fix.timestamp + 3000}});
                assert.equal(readLatitude(), Math.fround(40.501));
                gps.receive({token, fix: {...fix, latitude: 40.50103, timestamp: fix.timestamp + 4000}});
                assert.equal(readLatitude(), Math.fround(40.501));
                assert.equal(gpsCall(0xA8ED0BC2, 0), 0);
                assert.equal(readLatitude(), Math.fround(40.50103));
                assert.equal(gpsCall(0x69E4AAA8), 0x802440FF);

                const previous = token;
                assert.equal(gpsCall(0xA259CD67, 1), 0x802440FF);
                assert.equal(token, previous);
                assert.equal(driver(0xA259CD67, 0), 0);
                assert.ok(token > previous);
                gps.receive({token: previous, fix});
                assert.equal(gpsCall(0x7C16AC3A, position), 0);
                assert.equal(memory.lwu(position), 1);
                assert.equal(readLatitude(), 0);
                gps.receive({token, fix});
                assert.equal(readLatitude(), fix.latitude);
                assert.equal(gpsCall(0x6EED4811), 0);
                assert.equal(gpsCall(0xA259CD67, 0), 0x80244002);
            } finally {
                emulator.stop();
            }
        });
    }

    it('passes a host fix through the PSP GPS record and drops old samples on reopen', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {gps} = emulator;
            const receiver = emulator.context.moduleManager.getByName('sceUsbGps').getInstance(sceUsbGps)!;
            const state = 0x08802000, position = state + 4;
            let token = 0;
            gps.onRequest = request => token = request ?? 0;
            assert.equal(receiver.sceUsbGpsOpen(), 0);
            assert.ok(token > 0);
            const previous = token;
            const fix = {timestamp: Date.UTC(2026, 11, 27, 21, 13, 42), latitude: 40.5, longitude: -3.75,
                altitude: 680, speed: 10, heading: 135};
            gps.receive({token, fix});
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(emulator.memory.readUInt32(state), 3);
            assert.equal(receiver.sceUsbGpsGetData(position, 0), 0);
            assert.equal(emulator.memory.getPointerU16Array(position, 12).join(), '2026,12,27,21,13,42');
            assert.equal(emulator.memory.readFloat32(position + 24), 40.5);
            assert.equal(emulator.memory.readFloat32(position + 28), -3.75);
            assert.equal(emulator.memory.readFloat32(position + 32), 680);
            assert.equal(emulator.memory.readFloat32(position + 40), 36);
            assert.equal(emulator.memory.readFloat32(position + 44), 135);

            receiver.sceUsbGpsClose();
            assert.equal(token, 0);
            receiver.sceUsbGpsOpen();
            assert.ok(token > previous);
            gps.receive({token: previous, fix});
            receiver.sceUsbGpsGetState(state);
            assert.equal(emulator.memory.readUInt32(state), 1);
            gps.receive({token, fix});
            gps.receive({token});
            receiver.sceUsbGpsGetState(state);
            assert.equal(emulator.memory.readUInt32(state), 1);
        } finally {
            emulator.stop();
        }
    });

    it('restarts an open GPS receiver after loading a state and obtains a fresh host fix', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {context, gps} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const receiver = context.moduleManager.getByName('sceUsbGps').getInstance(sceUsbGps)!;
            let token = 0;
            gps.onRequest = request => token = request ?? 0;
            receiver.sceUsbGpsOpen();
            assert.equal(receiver.sceUsbGpsSetInitDataLocation(1), 0);
            assert.equal(receiver.sceUsbGpsSetStaticNavMode(1), 0);
            const previous = token;
            const fix = {timestamp: Date.UTC(2026, 11, 27), latitude: 40.5, longitude: -3.75};
            gps.receive({token, fix});
            await emulator.saveState();
            receiver.sceUsbGpsSetStaticNavMode(0);
            receiver.sceUsbGpsClose();
            await emulator.loadState();
            assert.ok(token > previous);
            const restored = emulator.context.moduleManager.getByName('sceUsbGps').getInstance(sceUsbGps)!;
            assert.equal(restored.sceUsbGpsGetInitDataLocation(0x08802000), 0);
            assert.equal(emulator.context.memory.lwu(0x08802000), 1);
            assert.equal(restored.sceUsbGpsGetStaticNavMode(0x08802005), 0);
            assert.equal(emulator.context.memory.lbu(0x08802005), 1);
            gps.receive({token: previous, fix});
            assert.equal(gps.fix, undefined);
            gps.receive({token, fix});
            assert.equal(gps.fix, fix);
            gps.receive({token, fix: {...fix, latitude: 40.50003, timestamp: fix.timestamp + 1000, speed: 0, accuracy: 10}});
            assert.equal(gps.fix?.latitude, fix.latitude);
        } finally {
            emulator.stop();
        }
    });

    it('loads and unloads the legacy USB modules used by Maplus', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const utility = emulator.context.moduleManager.getByName('sceUtility');
            assert.ok(utility.getByNid(0x0D5BC6D2));
            assert.ok(utility.getByNid(0xF64910F0));
            const loader = utility.getInstance(sceUtility)!;
            const manager = emulator.context.threadManager;
            const thread = manager.create('USB loader', 0, 0x20, 0x2000);
            manager.dispatchEnabled = false;
            assert.equal(loader.sceUtilityLoadUsbModule(0, thread), SceKernelErrors.ERROR_NET_MODULE_BAD_ID);
            assert.equal(loader.sceUtilityUnloadUsbModule(6), SceKernelErrors.ERROR_NET_MODULE_BAD_ID);
            assert.equal(loader.sceUtilityUnloadUsbModule(5), SceKernelErrors.ERROR_NET_MODULE_NOT_LOADED);
            assert.equal(loader.sceUtilityLoadUsbModule(2, thread), 0);
            assert.equal(loader.sceUtilityLoadUsbModule(5, thread), 0);
            assert.equal(loader.sceUtilityLoadUsbModule(5, thread), SceKernelErrors.ERROR_NET_MODULE_ALREADY_LOADED);
            assert.equal(loader.sceUtilityUnloadUsbModule(5), 0);
            assert.equal(loader.sceUtilityUnloadUsbModule(2), 0);
            assert.equal(loader.sceUtilityLoadUsbModule(2, thread), 0);
        } finally {
            emulator.stop();
        }
    });

    it('opens and closes the receiver without reporting a position fix', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const gps = emulator.context.moduleManager.getByName('sceUsbGps');
            for (const nid of [0x9F267D34, 0x7C16AC3A, 0x934EC2B2, 0x6EED4811]) assert.ok(gps.getByNid(nid));
            const receiver = gps.getInstance(sceUsbGps)!;
            const {memory} = emulator;
            const state = 0x08802000, position = state + 4, satellites = position + 64;
            memory.memset(state, 0xaa, 4 + 64 + 200);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 0);
            assert.equal(receiver.sceUsbGpsOpen(), 0);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 1);
            const lastWord = Memory.MAIN_OFFSET + memory.mainRamSize - 4;
            assert.equal(receiver.sceUsbGpsGetData(position, lastWord), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(memory.lbu(position), 0xaa);
            assert.equal(receiver.sceUsbGpsGetData(position, satellites), 0);
            assert.ok(memory.readBytes(position, 48).every(byte => byte === 0));
            assert.ok(memory.readBytes(satellites, 196).every(byte => byte === 0));
            assert.equal(memory.lbu(position + 48), 0xaa);
            assert.equal(memory.lbu(satellites + 196), 0xaa);
            assert.equal(receiver.sceUsbGpsGetData(0, 0), 0);
            assert.equal(receiver.sceUsbGpsClose(), 0);
            assert.equal(receiver.sceUsbGpsGetState(state), 0);
            assert.equal(memory.readUInt32(state), 0);
        } finally {
            emulator.stop();
        }
    });
});
