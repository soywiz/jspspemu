import {create, Memory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {KernelClock} from '../../src/hle/manager/kernelclock';
import {sceUsb, sceUsbCam} from '../../src/hle/module/sceUsbCam';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it, Object_definePropertyTemporarilly} from '../@microtest';
import {syscallFixture} from './syscallFixture';

function withCamera(test: (emulator: Emulator, usb: sceUsb, camera: sceUsbCam) => void) {
    const emulator = new Emulator();
    emulator.start();
    try {
        const modules = emulator.context.moduleManager;
        const usb = modules.getByName('sceUsb').getInstance(sceUsb)!;
        const cam = modules.getByName('sceUsbCam').getInstance(sceUsbCam)!;
        test(emulator, usb, cam);
    } finally {
        emulator.stop();
    }
}

describe('USB camera', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reports USB accessory information errors without writing guest output on ${backend}`, () => {
            const emulator = new Emulator(create());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const {state} = context.threadManager.create('Accessory query', 0, 0x20);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, state);
                const output = 0x08830000, bus = output + 0x20, cam = output + 0x40;
                memory.sw(output, 0x11223344);
                memory.sw(output + 4, 0x55667788);
                memory.getPointerStream(bus, 0x20)!.writeStringz('USBBusDriver');
                memory.getPointerStream(cam, 0x20)!.writeStringz('USBCamDriver');
                const info = (address = output) => call('sceUsbAcc', 0x0CD7D4AA, address);
                const usb = (nid: number, ...args: number[]) => call('sceUsb', nid, ...args);
                const status = () => call('sceUsbAcc', 0x79A1C743);
                const checkOutput = () => {
                    assert.equal(memory.lwu(output), 0x11223344);
                    assert.equal(memory.lwu(output + 4), 0x55667788);
                };

                assert.equal(info(0), SceKernelErrors.ERROR_USB_INVALID_ARGUMENT);
                assert.equal(info(0x88010000), SceKernelErrors.ERROR_USB_INVALID_ARGUMENT);
                assert.equal(info(Memory.MAIN_OFFSET + memory.mainRamSize - 7), SceKernelErrors.ERROR_USB_INVALID_ARGUMENT);
                assert.equal(info(), SceKernelErrors.ERROR_USB_BUS_DRIVER_NOT_STARTED);
                assert.equal(usb(0xAE5DE6AF, bus, 0, 0), 0);
                emulator.setUsbHostConnection(true);
                assert.equal(info(), SceKernelErrors.ERROR_USB_BUS_DRIVER_NOT_STARTED);
                checkOutput();

                let token = 0;
                emulator.camera.onRequest = request => { token = request?.token ?? 0; };
                assert.equal(usb(0xAE5DE6AF, cam, 0, 0), 0);
                assert.equal(usb(0x586DB82C, 0x282), 0);
                assert.ok(token > 0);
                emulator.camera.receive({token, connected: true});
                assert.equal(info(), SceKernelErrors.ERROR_USBACC_NOT_AUTHENTICATED);
                assert.equal(info(), status());
                assert.equal(info(0), SceKernelErrors.ERROR_USB_INVALID_ARGUMENT);
                checkOutput();

                emulator.camera.receive({token, connected: false});
                assert.equal(info(), SceKernelErrors.ERROR_USB_BUS_DRIVER_NOT_STARTED);
                checkOutput();
            } finally {
                emulator.stop();
            }
        });

        it(`applies white balance from setup and IOCTL imports on ${backend}`, () => {
            const emulator = new Emulator(create());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const {context} = emulator;
                const {state} = context.threadManager.create('Camera white balance', 0, 0x20);
                const {memory, call} = syscallFixture(backend === 'interpreter', context, state);
                const params = 0x08830000, mode = params + 128, name = params + 256;
                const ioctl = 0x1E958148, setMode = 0x0F, getMode = 0x8000000F;
                assert.equal(call('sceUsbCam', ioctl, getMode, mode), 0x80243908);
                memory.getPointerStream(name, 32)!.writeStringz('USBCamDriver');
                assert.equal(call('sceUsb', 0xAE5DE6AF, name, 0, 0), 0);
                assert.equal(call('sceUsbCam', ioctl, getMode, mode), 0x80243902);
                let request: CameraRequest | undefined;
                emulator.camera.onRequest = next => { request = next; };
                assert.equal(call('sceUsb', 0x586DB82C, 0x282), 0);
                emulator.camera.receive({token: request!.token, connected: true});

                const normal = memory.getPointerU32Array(params, 48);
                normal.set([48, 0, 6, 1, 125, 128, 64, 0, 0, 16384, 0, 8]);
                assert.equal(call('sceUsbCam', 0x17F7B2FB, params, 0, 0), 0);
                assert.equal(call('sceUsbCam', 0x574A8C3F), 0);
                const get = () => {
                    assert.equal(call('sceUsbCam_driver', ioctl, getMode, mode), 0);
                    return memory.lwu(mode);
                };
                assert.equal(get(), 1);
                assert.equal(request!.format!.image!.whiteBalance, 1);
                memory.sw(mode, 3);
                assert.equal(call('sceUsbCam_driver', ioctl, setMode, mode), 0);
                assert.equal(get(), 3);
                assert.equal(request!.format!.image!.whiteBalance, 3);
                const changed = request!.token;
                assert.equal(call('sceUsbCam', ioctl, setMode, mode), 0);
                memory.sw(mode, 4);
                assert.equal(call('sceUsbCam', ioctl, setMode, mode), 0x80243905);
                normal[3] = 4;
                assert.equal(call('sceUsbCam', 0x17F7B2FB, params, 0, 0), 0x80243905);
                assert.equal(get(), 3);
                assert.equal(request!.token, changed);

                const extended = memory.getPointerU32Array(params, 100);
                extended.fill(0);
                extended.set([100, 0, 2, 6]);
                extended[6] = 2;
                extended[11] = 1;
                extended[22] = 16384;
                assert.equal(call('sceUsbCam', 0xCFE9E999, params, 0, 0), 0);
                assert.equal(get(), 2);
                assert.equal(request!.format!.image!.whiteBalance, 2);
                assert.equal(request!.format!.mainsFrequency, 50);
                memory.sw(mode, 0);
                assert.equal(call('sceUsbCam', ioctl, setMode, mode), 0);
                assert.equal(get(), 0);
                assert.equal(request!.format!.image!.whiteBalance, 0);
            } finally {
                emulator.stop();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`controls USB charging and reports a supply timeout through the Power driver on the ${backend}`, async () => {
            const emulator = new Emulator(create(Memory.EXTENDED_RAM_SIZE));
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const {call, memory} = syscallFixture(interpreted, context);
                const status = () => call('scePower', 0xB4432BC8);
                const isCharging = () => call('scePower', 0x1E490401);
                const driver = (nid: number) => call('scePower_driver', nid);
                const syscon = (mode: number) => call('sceSyscon_driver', 0x2BE8EBC2, mode);
                const output = 0x08830000;
                const expectSupplyStatus = (expected: number) => {
                    assert.equal(call('sceSyscon_driver', 0x22240B41, output), 0);
                    assert.equal(memory.lwu(output), expected);
                };
                const ac = (connected: boolean, level = 0.6) =>
                    emulator.setBatteryInfo({acSupplied: connected, charging: connected, level, lifetime: 3600});
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };

                ac(false);
                assert.equal(driver(0x733F973B), 0);
                assert.equal(driver(0x72D1B53A), 1);
                assert.equal(status(), 0);
                advance(4_000_000);
                emulator.setUsbHostConnection(true);
                advance(1_100_000);
                assert.equal(status(), 1);
                expectSupplyStatus(0x42);
                assert.equal(call('sceSyscon_driver', 0xE9FF8226, 0), 0);
                assert.equal(status(), 0);
                assert.equal(syscon(6), 0);
                assert.equal(syscon(4), 0);
                assert.equal(status(), 0);
                assert.equal(syscon(6), 0);
                assert.equal(status(), 1);
                ac(false, 1);
                assert.equal(status(), 0);
                expectSupplyStatus(0x42);
                ac(true);
                assert.equal(status(), 0x80);
                expectSupplyStatus(0x82);
                ac(false);
                assert.equal(status(), 1);

                emulator.setUsbHostConnection(true, false);
                advance(4_990_000);
                assert.equal(status(), 0);
                await emulator.saveState();
                advance(20_000);
                assert.equal(status(), 3);
                await emulator.loadState();
                assert.equal(status(), 0);
                advance(20_000);
                assert.equal(status(), 3);
                assert.equal(isCharging(), 0);
                expectSupplyStatus(0x02);
                emulator.setUsbHostConnection(true);
                assert.equal(status(), 3);
                ac(true);
                assert.equal(status(), 0x80);
                ac(false);
                assert.equal(status(), 0);
                assert.equal(driver(0x72D1B53A), 0);
                assert.equal(status(), 1);
                assert.equal(driver(0x90285886), 0);
                assert.equal(status(), 0);
                assert.equal(driver(0x733F973B), 0);
                assert.equal(status(), 1);
                assert.equal(driver(0x7EAA4247), 0);
                assert.equal(status(), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`tracks host USB power and driver state through both PSP libraries on the ${backend}`, () => {
            for (const slim of [false, true]) {
                const emulator = new Emulator(create(Memory.STANDARD_RAM_SIZE * (slim ? 2 : 1)));
                emulator.interpreted = interpreted;
                emulator.start();
                try {
                    emulator.setBatteryInfo({charging: false, level: 0.6, lifetime: 3600});
                    const thread = emulator.context.threadManager.create('USB host connection', 0, 0x20, 0x2000);
                    const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                    const usb = (nid: number, ...args: number[]) => call('sceUsb', nid, ...args);
                    const driver = (nid: number, ...args: number[]) => call('sceUsb_driver', nid, ...args);
                    const charging = () => call('scePower', 0x1E490401);
                    const chargingCapability = () => call('scePower_driver', 0x5F5006D2);
                    const bus = 0x08830000, product = 0x1c8;
                    memory.getPointerStream(bus, 32)!.writeStringz('USBBusDriver');
                    assert.equal(chargingCapability(), Number(slim));
                    if (!slim) {
                        assert.equal(call('scePower_driver', 0x72D1B53A), SceKernelErrors.ERROR_NOT_SUPPORTED);
                        assert.equal(call('scePower_driver', 0x7EAA4247), SceKernelErrors.ERROR_NOT_SUPPORTED);
                    }
                    assert.equal(usb(0x112CC951, bus), 2);
                    assert.equal(driver(0xAE5DE6AF, bus, 0, 0), 0);
                    assert.equal(driver(0x112CC951, bus), 1);
                    assert.equal(driver(0xE20B23A6, product, 1), 0);
                    assert.equal(usb(0xC21645A4), 0x212);
                    assert.equal(charging(), 0);
                    usb(0x5BE0E002, 0x20, 0, 0);
                    assert.ok(thread.waitingPromise);
                    emulator.setUsbHostConnection(true, false);
                    assert.equal(thread.waitingPromise, null);
                    assert.equal(thread.state.V0, 0x222);
                    assert.equal(driver(0xC21645A4), 0x222);
                    assert.equal(charging(), 0);
                    emulator.setUsbHostConnection(true);
                    assert.equal(charging(), Number(slim));
                    assert.equal(chargingCapability(), Number(slim));
                    assert.equal(call('scePower', 0xB4432BC8), Number(slim));
                    assert.equal(call('scePower', 0x87440F5E), 0);
                    emulator.setBatteryInfo({charging: true, level: 0.6, lifetime: 3600});
                    assert.equal(call('scePower', 0xB4432BC8), 0x80);
                    assert.equal(call('scePower_driver', 0x10CE273F), 0);
                    assert.equal(call('scePower', 0xB4432BC8), 2);
                    assert.equal(charging(), 0);
                    emulator.setBatteryInfo({charging: false, level: 0.6, lifetime: 3600});
                    assert.equal(call('scePower', 0xB4432BC8), Number(slim));
                    const supplyStatus = bus + 32;
                    emulator.setBatteryInfo({charging: false, present: false, level: 0.1, lifetime: 3600});
                    assert.equal(call('scePower', 0x27F3292C), 0);
                    while (emulator.context.threadManager.clock.runDue()) { }
                    assert.equal(call('scePower', 0xB4432BC8), SceKernelErrors.PSP_POWER_ERROR_NO_BATTERY);
                    assert.equal(call('sceSyscon_driver', 0x22240B41, supplyStatus), 0);
                    assert.equal(memory.lwu(supplyStatus), 0);
                    emulator.setBatteryInfo({charging: false, present: true, level: 0.1, lifetime: 3600});
                    assert.equal(call('sceSyscon_driver', 0x22240B41, supplyStatus), 0);
                    assert.equal(memory.lwu(supplyStatus), slim ? 0x62 : 0x02);
                    assert.equal(call('scePower', 0x27F3292C), 0);
                    while (emulator.context.threadManager.clock.runDue()) { }
                    assert.equal(charging(), SceKernelErrors.PSP_POWER_ERROR_DETECTING);
                    emulator.context.threadManager.clock.advanceMicroseconds(21_000);
                    while (emulator.context.threadManager.clock.runDue()) { }
                    assert.equal(charging(), Number(slim));
                    assert.equal(usb(0x586DB82C, product), 0);
                    assert.equal(charging(), 0);
                    assert.equal(usb(0xE20B23A6, product, 1), 0);
                    assert.equal(charging(), Number(slim));
                    if (slim) {
                        assert.equal(call('scePower_driver', 0x7EAA4247), 0);
                        assert.equal(charging(), 0);
                        emulator.setUsbHostConnection(false);
                        emulator.setUsbHostConnection(true);
                        assert.equal(charging(), 0);
                        assert.equal(usb(0xE20B23A6, product, 1), 0);
                        assert.equal(charging(), 1);
                    }
                    emulator.setUsbHostConnection(false);
                    assert.equal(charging(), 0);
                    emulator.setUsbHostConnection(true);
                    assert.equal(charging(), Number(slim));
                    assert.equal(driver(0xC572A9C8, product), 0);
                    assert.equal(driver(0xC21645A4), 0x122);
                    assert.equal(charging(), 0);
                    assert.equal(usb(0xC2464FA0, bus, 0, 0), 0);
                    assert.equal(usb(0x112CC951, bus), 2);
                    assert.equal(usb(0xC21645A4), 0x80243007);
                    assert.equal(chargingCapability(), Number(slim));
                } finally { emulator.stop(); }
            }
        });

        it(`waits for PSP USB state changes and timeout on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('USB waiter', 0, 0x20, 0x2000);
                const controller = threadManager.create('USB controller', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const control = syscallFixture(interpreted, emulator.context, controller.state).call;
                const usb = (nid: number, ...args: number[]) => call('sceUsb', nid, ...args);
                const driver = 0x08830000, timeout = driver + 32;
                memory.getPointerStream(driver, 32)!.writeStringz('USBCamDriver');
                let token = 0;
                emulator.camera.onRequest = request => token = request?.token ?? 0;
                assert.equal(control('sceUsb', 0xAE5DE6AF, driver, 0, 0), 0);
                assert.equal(control('sceUsb', 0x586DB82C, 0x282), 0);
                assert.ok(token > 0);
                assert.equal(usb(0x5BE0E002, 0, 0, 0), SceKernelErrors.ERROR_KERNEL_EVENT_FLAG_ILLEGAL_WAIT_PATTERN);
                assert.equal(usb(0x5BE0E002, 0x20, 2, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_MODE);
                memory.sw(timeout, 100000);
                usb(0x5BE0E002, 0x20, 0, timeout);
                assert.ok(thread.waitingPromise);
                emulator.camera.receive({token, connected: true});
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0x222);
                assert.ok(memory.lwu(timeout) > 0);
                assert.equal(usb(0x616F2B61, 0x120, 1, 0), 0x222);

                usb(0x616F2B61, 0x110, 0, 0);
                assert.ok(thread.waitingPromise);
                assert.equal(control('sceUsb', 0xC572A9C8, 0x282), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0x112);
                memory.sw(timeout, 1000);
                usb(0x5BE0E002, 0x20, 1, timeout);
                assert.ok(thread.waitingPromise);
                threadManager.clock.advanceMicroseconds(2000);
                while (threadManager.clock.runDue()) { }
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0 >>> 0, 0x80243008);
                assert.equal(memory.lwu(timeout), 0);
                memory.sw(timeout, 100000);
                usb(0x616F2B61, 0x20, 1, timeout);
                assert.ok(thread.waitingPromise);
                assert.equal(control('sceUsb_driver', 0x1C360735), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0 >>> 0, 0x80243009);
                assert.ok(memory.lwu(timeout) > 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`applies camera image controls from setup and live guest imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, output = params + 128;
                const standard = memory.getPointerU32Array(params, 48);
                standard.set([48, 0, 6, 0, 125, 128, 64, 0, 0, 16384, 0, 8]);
                let lastRequest: CameraRequest | undefined;
                emulator.camera.onRequest = request => { lastRequest = request; };
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(camera(0x574A8C3F), 0);
                assert.equal(camera(0x70F522C5, output), 0);
                assert.equal(memory.lwu(output), 128);
                const controls = [
                    [0x4F3D84D5, 0x70F522C5, 'brightness', 144, 256, 0x80243906],
                    [0x09C26C7E, 0xA063A957, 'contrast', 75, 256, 0x80243906],
                    [0x6E205974, 0x383E9FA8, 'saturation', 18, 256, 0x80243906],
                    [0x622F83CC, 0xFDB68C23, 'sharpness', 153, 256, 0x80243906],
                    [0x1D686870, 0x2BCD50C0, 'evLevel', 12, 17, 0x80243905],
                    [0xD4876173, 0x994471E0, 'effectMode', 4, undefined, undefined],
                ] as const;
                for (const [set, get, field, value, invalid, error] of controls) {
                    const previous = lastRequest?.token;
                    assert.equal(camera(set, value), 0);
                    assert.ok(lastRequest?.token !== previous);
                    assert.equal(lastRequest?.format?.image?.[field], value);
                    const token = lastRequest?.token;
                    if (invalid !== undefined) assert.equal(camera(set, invalid), error);
                    assert.equal(camera(set, value), 0);
                    assert.equal(lastRequest?.token, token);
                    assert.equal(camera(get, 0), 0x80243904);
                    assert.equal(camera(get, output), 0);
                    assert.equal(memory.lwu(output), value);
                }
                assert.equal(camera(0xD4876173, 0xffffffff), 0);
                assert.equal(camera(0x994471E0, output), 0);
                assert.equal(memory.lwu(output), 6);
                assert.equal(lastRequest?.format?.image?.effectMode, 6);

                const extended = memory.getPointerU32Array(params, 100);
                extended.set([100, 0, 3, 6, 0, 0, 0, 80, 145, 83, 35]);
                extended[11] = 0;
                extended[16] = 3;
                extended[22] = 16384;
                extended[24] = 4;
                assert.equal(camera(0xCFE9E999, params, 0, 0), 0);
                const applied = lastRequest?.format?.image;
                assert.equal([applied?.brightness, applied?.contrast, applied?.saturation, applied?.sharpness,
                    applied?.effectMode, applied?.evLevel].join(), '145,83,80,35,3,4');
            } finally {
                emulator.stop();
            }
        });

        it(`sets anti-flicker through user, driver and IOCTL imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const params = 0x08830000, value = params + 128, name = params + 256;
                const get = 0xAA7D94BA, set = 0x6784E6A8, ioctl = 0x1E958148;
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const driver = (nid: number, ...args: number[]) => call('sceUsbCam_driver', nid, ...args);
                assert.equal(camera(get, 0), 0x80243904);
                assert.equal(camera(get, value), 0x80243908);
                assert.equal(camera(set, 1), 0x80243908);
                memory.getPointerStream(name, 32)!.writeStringz('USBCamDriver');
                assert.equal(call('sceUsb', 0xAE5DE6AF, name, 0, 0), 0);
                assert.equal(camera(get, value), 0x80243902);

                let request: CameraRequest | undefined;
                emulator.camera.onRequest = next => { request = next; };
                assert.equal(call('sceUsb', 0x586DB82C, 0x282), 0);
                assert.equal(camera(set, 1), 0x80243902);
                emulator.camera.receive({token: request!.token, connected: true});
                assert.equal(driver(get, value), 0);
                assert.equal(memory.lwu(value), 0);

                memory.getPointerU32Array(params, 48).set([48, 0, 6, 0, 125, 128, 64, 0, 0, 16384, 0, 8]);
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(camera(0x574A8C3F), 0);
                const initial = request!.token;
                assert.equal(driver(set, 1), 0);
                assert.ok(request!.token !== initial);
                assert.equal(request!.format!.mainsFrequency, 50);
                const first = request!.token;
                assert.equal(camera(set, 1), 0);
                assert.equal(camera(set, 3), 0x80243905);
                assert.equal(camera(set, 0xffffffff), 0x80243905);
                assert.equal(request!.token, first);
                assert.equal(driver(ioctl, 0x80000010, value), 0);
                assert.equal(memory.lwu(value), 1);
                memory.sw(value, 2);
                assert.equal(camera(ioctl, 0x10, value), 0);
                assert.equal(request!.format!.mainsFrequency, 60);
                assert.equal(camera(get, value), 0);
                assert.equal(memory.lwu(value), 2);
                assert.equal(camera(ioctl, 0x10, 0), 0x80243907);
                assert.equal(camera(ioctl, 0x10, 1), 0x80243904);
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(request!.format!.mainsFrequency, 60);

                const extended = memory.getPointerU32Array(params, 100);
                extended.fill(0);
                extended.set([100, 0, 3, 6]);
                extended[11] = 3;
                extended[22] = 16384;
                const beforeSetup = request!.token;
                assert.equal(camera(0xCFE9E999, params, 0, 0), 0x80243905);
                assert.equal(request!.token, beforeSetup);
                extended[11] = 1;
                assert.equal(camera(0xCFE9E999, params, 0, 0), 0);
                assert.equal(request!.format!.mainsFrequency, 50);
                assert.equal(camera(get, value), 0);
                assert.equal(memory.lwu(value), 1);
                assert.equal(camera(set, 0), 0);
                assert.equal(request!.format!.mainsFrequency, undefined);
            } finally {
                emulator.stop();
            }
        });

        it(`routes the private camera control dispatcher to live image controls on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, value = params + 128;
                const control = (id: number, address = value) => camera(0x1E958148, id, address) >>> 0;
                memory.getPointerU32Array(params, 48).set([48, 0, 6, 0, 125, 128, 64, 0, 0, 16384, 0, 8]);
                let lastRequest: CameraRequest | undefined;
                emulator.camera.onRequest = request => { lastRequest = request; };
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(camera(0x574A8C3F), 0);

                assert.equal(control(0x80000001), 0);
                assert.equal(memory.lwu(value), 128);
                memory.sw(value, 173);
                assert.equal(control(1), 0);
                assert.equal(lastRequest?.format?.image?.brightness, 173);
                memory.sw(value, 0);
                assert.equal(camera(0x70F522C5, value), 0);
                assert.equal(memory.lwu(value), 173);
                assert.equal(camera(0x09C26C7E, 50), 0);
                assert.equal(control(0x80000002), 0);
                assert.equal(memory.lwu(value), 50);

                memory.sw(value, 0x00010101);
                assert.equal(control(6), 0);
                assert.equal(lastRequest?.format?.flip, true);
                assert.equal(lastRequest?.format?.mirror, true);
                assert.equal(control(0x80000006), 0);
                assert.equal(memory.lwu(value), 0x00010101);
                memory.sw(value, 20);
                assert.equal(control(5), 0);
                assert.equal(lastRequest?.format?.zoom, 2);
                assert.equal(control(0x80000005), 0);
                assert.equal(memory.lwu(value), 20);

                memory.sw(value, 256);
                assert.equal(control(1), 0x80243906);
                assert.equal(control(0x14), 0x80243905);
                assert.equal(control(0x80000001, 0), 0x80243907);
                assert.equal(control(0x80000001, 0x09fffffe), 0x80243904);
                assert.equal(control(0x10), 0x80243908);
                assert.equal(control(0x8000000a), 0x8024390d);
                assert.equal(memory.lwu(value), 256);
                assert.equal(lastRequest?.format?.image?.brightness, 173);
            } finally {
                emulator.stop();
            }
        });

        it(`renegotiates camera dimensions and frame rate through guest commands on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, value = params + 128;
                const control = (id: number) => camera(0x1E958148, id, value) >>> 0;
                memory.getPointerU32Array(params, 48).set([48, 0, 6, 0, 125, 128, 64, 0, 0, 16384, 0, 8]);
                let lastRequest: CameraRequest | undefined;
                emulator.camera.onRequest = request => { lastRequest = request; };
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(camera(0x574A8C3F), 0);
                const initial = lastRequest!;
                const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
                emulator.camera.receive({token: initial.token, connected: true, jpeg});

                assert.equal(control(0x8000000d), 0);
                assert.equal(memory.lwu(value), 6);
                memory.sw(value, 7);
                assert.equal(control(9), 0);
                assert.equal(lastRequest?.format?.width, 480);
                assert.equal(lastRequest?.format?.height, 272);
                assert.equal(lastRequest?.format?.maxBytes, 16384);
                assert.ok(initial.token !== lastRequest?.token);
                assert.equal(emulator.camera.frame, undefined);
                assert.equal(control(0x80000009), 0x8024390d);

                memory.sw(value, 4);
                assert.equal(control(0x0d), 0);
                assert.equal(lastRequest?.format?.fps, 15);
                memory.sw(value, 0);
                assert.equal(control(0x8000000d), 0);
                assert.equal(memory.lwu(value), 4);
                const adjusted = lastRequest!;
                memory.sw(value, 9);
                assert.equal(control(9), 0x80243905);
                assert.equal(control(0x0d), 0x80243905);
                assert.equal(lastRequest!.token, adjusted.token);
                emulator.camera.receive({token: initial.token, connected: true, jpeg});
                assert.equal(emulator.camera.frame, undefined);
                emulator.camera.receive({token: adjusted.token, connected: true, jpeg});
                assert.equal(camera(0x99D86281, value + 16, 8), 0);
                assert.equal(camera(0x41E73E95), jpeg.length);
                assert.equal(memory.lwu(value + 16), 0xd9ffd8ff);
            } finally {
                emulator.stop();
            }
        });

        it(`applies the camera output mode from a firmware resolution pair on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, value = params + 128;
                const control = (id: number, address = value) => camera(0x1E958148, id, address) >>> 0;
                memory.getPointerU32Array(params, 48).set([48, 0, 6, 0, 125, 128, 64, 0, 0, 16384, 0, 8]);
                let lastRequest: CameraRequest | undefined;
                emulator.camera.onRequest = request => { lastRequest = request; };
                assert.equal(camera(0x17F7B2FB, params, 0, 0), 0);
                assert.equal(camera(0x574A8C3F), 0);
                assert.equal(control(0x8000000c), 0);
                assert.equal(memory.lwu(value), 6);
                assert.equal(memory.lwu(value + 4), 0);

                memory.getPointerU32Array(value, 8).set([6, 5]);
                assert.equal(control(0x0c), 0);
                assert.equal(lastRequest?.format?.width, 480);
                assert.equal(lastRequest?.format?.height, 272);
                const token = lastRequest?.token;
                memory.getPointerU32Array(value, 8).set([0, 5]);
                assert.equal(control(0x0c), 0x80243905);
                assert.equal(control(0x8000000c, 0x09fffffc), 0x80243904);
                assert.equal(lastRequest?.token, token);
                assert.equal(control(0x8000000c), 0);
                assert.equal(memory.lwu(value), 6);
                assert.equal(memory.lwu(value + 4), 5);
                memory.getPointerU32Array(value, 8).set([9, 3]);
                assert.equal(control(0x0c), 0);
                assert.equal(lastRequest?.format?.width, 352);
                assert.equal(lastRequest?.format?.height, 288);
                assert.equal(control(0x8000000c), 0);
                assert.equal(memory.lwu(value), 9);
                assert.equal(memory.lwu(value + 4), 3);
            } finally {
                emulator.stop();
            }
        });

        it(`exposes the fixed lens and callback registration lifecycle on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {threadManager} = emulator.context;
                const {state} = threadManager.create('Camera lens callback', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, state);
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const name = 0x08830000;
                memory.getPointerStream(name, 32)!.writeStringz('psp lens');
                const callback = call('ThreadManForUser', 0xE81CAF8F, name, name + 32, 0);
                assert.ok(callback > 0);
                assert.equal(camera(0x00631D06), 1);
                assert.equal(camera(0x4C34F553), 0);
                assert.equal(camera(0x11A1F128), 0);
                assert.equal(camera(0xF93C4669, 1), 0);
                assert.equal(camera(0x11A1F128), 1);
                assert.equal(camera(0xF93C4669, 0), 0);
                assert.equal(camera(0x11A1F128), 0);
                assert.equal(camera(0x41EE8797), 0x8024390f);
                assert.equal(camera(0xD293A100, 0), 0x80243905);
                assert.equal(camera(0xD293A100, callback), 0);
                assert.equal(camera(0x41EE8797), callback);
                assert.equal(camera(0xD293A100, callback), 0);
                assert.equal(camera(0xD293A100, callback), 0x80243910);
                assert.equal(camera(0x41EE8797), 0x8024390f);
            } finally {
                emulator.stop();
            }
        });

        it(`configures extended video and waits for camera frame transfers on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('camera reader', 0, 0x20, 0x2000);
                const control = threadManager.create('camera controller', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const controller = syscallFixture(interpreted, emulator.context, control.state).call;
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, destination = params + 128;
                const settings = memory.getPointerU32Array(params, 100);
                settings.set([100, 9, 5, 6]);
                settings[22] = 16384;
                let token = 0;
                let reverse = '';
                let zoom = 1;
                emulator.camera.onRequest = request => {
                    token = request?.token ?? 0;
                    if (request?.format) {
                        const {width, height, fps, maxBytes, flip, mirror} = request.format;
                        assert.equal([width, height, fps, maxBytes].join(), '480,272,30,16384');
                        reverse = [!!flip, !!mirror].join();
                        zoom = request.format.zoom ?? 1;
                    }
                };
                assert.equal(camera(0xCFE9E999, params, 0, 0), 0);
                assert.equal(camera(0xF90B2293), 0x8024390C);
                assert.equal(camera(0x574A8C3F), 0);
                assert.ok(token > 0);
                assert.equal(reverse, 'false,false');
                const originalToken = token;
                assert.equal(camera(0x951BEDF5, 0x101), 0);
                assert.equal(reverse, 'true,true');
                assert.ok(token !== originalToken);
                assert.equal(camera(0xD5279339, 0), 0x80243904);
                assert.equal(camera(0xD5279339, destination), 0);
                assert.equal(memory.lwu(destination), 0x10101);
                const updatedToken = token;
                assert.equal(camera(0x951BEDF5, 0x101), 0);
                assert.equal(token, updatedToken);
                emulator.camera.receive({token: originalToken, connected: true, jpeg: new Uint8Array([0x11])});
                assert.equal(emulator.camera.frame, undefined);
                assert.equal(camera(0x9E8AAF8D, destination), 0);
                assert.equal(memory.lwu(destination), 10);
                assert.equal(camera(0xC484901F, 81), 0x80243905);
                assert.equal(token, updatedToken);
                assert.equal(camera(0xC484901F, 20), 0);
                assert.equal(zoom, 2);
                assert.ok(token !== updatedToken);
                assert.equal(camera(0x9E8AAF8D, destination), 0);
                assert.equal(memory.lwu(destination), 20);
                assert.equal(reverse, 'true,true');
                memory.memset(destination - 1, 0xCC, 10);
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };

                assert.equal(camera(0x7DAC0C71, 0, 8), 0x80243907);
                camera(0x7DAC0C71, destination, 8);
                assert.ok(thread.waitingPromise);
                advance(1000);
                assert.ok(thread.waitingPromise);
                assert.equal(controller('sceUsbCam', 0x99D86281, destination, 8), 0x80243909);
                const jpeg = new Uint8Array([255, 216, 255, 217]);
                emulator.camera.receive({token, connected: true, jpeg});
                assert.equal(memory.lbu(destination), 0xCC);
                advance(34000);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 4);
                assert.equal(memory.getPointerU8Array(destination - 1, 6).join(), '204,255,216,255,217,204');

                assert.equal(camera(0x99D86281, destination + 4, 2), 0);
                camera(0xF90B2293);
                assert.ok(thread.waitingPromise);
                advance(34000);
                assert.equal(thread.state.V0 >>> 0, 0x8024390A);
                assert.equal(camera(0xDF9D0C92), 0);
                assert.equal(memory.lbu(destination + 6), 0xCC);

                emulator.camera.receive({token, connected: false});
                camera(0x7DAC0C71, destination, 8);
                assert.ok(thread.waitingPromise);
                advance(34000);
                assert.equal(thread.state.V0 >>> 0, 0x8024390E);
                camera(0x7DAC0C71, destination, 8);
                assert.ok(thread.waitingPromise);
                assert.equal(controller('sceUsbCam', 0x6CF32CB9), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0);
                assert.equal(camera(0xF90B2293), 0x8024390C);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`captures camera microphone PCM and cancels an outstanding read on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('camera microphone', 0, 0x20, 0x2000);
                const control = threadManager.create('camera controller', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const controller = syscallFixture(interpreted, emulator.context, control.state).call;
                const camera = (nid: number, ...args: number[]) => call('sceUsbCam', nid, ...args);
                const params = 0x08830000, destination = params + 64, work = params + 0x200;
                memory.sw(params, 0x24);
                memory.sw(params + 0x1c, 48000);
                let token = 0;
                emulator.microphone.onRequest = request => token = request ?? 0;
                assert.equal(camera(0x2E930264, params, work, 0x107), 0x8024390A);
                assert.equal(camera(0x2E930264, params, work, 0x108), 0);
                assert.equal(camera(0x82A64030), 0);
                assert.equal(camera(0x36636925, destination, 127), 0x80243903);
                memory.memset(destination, 0xcc, 129);
                camera(0x36636925, destination, 128);
                assert.ok(token && thread.waitingPromise);
                emulator.microphone.receive({token, connected: true});
                emulator.microphone.receive({token, sampleRate: 48000, samples: new Float32Array(64).fill(.25)});
                threadManager.clock.advanceMicroseconds(1200);
                while (threadManager.clock.runDue()) { }
                assert.ok(thread.waitingPromise);
                assert.equal(memory.lbu(destination), 0xcc);
                threadManager.clock.advanceMicroseconds(200);
                while (threadManager.clock.runDue()) { }
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 128);
                assert.equal(memory.readInt16(destination), 8192);
                assert.equal(memory.readInt16(destination + 126), 8192);
                assert.equal(memory.lbu(destination + 128), 0xcc);
                assert.equal(camera(0x5778B452), 128);
                emulator.microphone.offer();
                camera(0x36636925, destination, 128);
                assert.ok(thread.waitingPromise);
                assert.equal(controller('sceUsbCam', 0x5145868A), 0);
                assert.equal(thread.waitingPromise, null);
                assert.equal(thread.state.V0, 0);
                threadManager.clock.advanceMicroseconds(5000);
                while (threadManager.clock.runDue()) { }
                assert.equal(memory.readInt16(destination), 8192);
                assert.equal(camera(0x5778B452), 0);
                assert.equal(emulator.microphone.connected, true);
                emulator.microphone.release('audio');
                assert.equal(emulator.microphone.connected, false);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

    it('links the PSP camera video and audio imports even without a host device', () => {
        withCamera(emulator => {
            const modules = emulator.context.moduleManager;
            const usb = modules.getByName('sceUsb');
            for (const nid of [0x586DB82C, 0xAE5DE6AF, 0xC21645A4, 0xC2464FA0, 0xC572A9C8]) assert.ok(usb.getByNid(nid));
            const cam = modules.getByName('sceUsbCam');
            for (const nid of [0x03ED7A82, 0x17F7B2FB, 0x3DC0088E, 0x41E73E95, 0x5145868A, 0x574A8C3F, 0x5778B452,
                0x6CF32CB9, 0x82A64030, 0x99D86281, 0xB048A67D, 0xF8847F60, 0xF93C4669]) assert.ok(cam.getByNid(nid));
        });
    });

    for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
        it(`tracks the USB drivers loaded by both Utility APIs on ${backend}`, () => {
            const emulator = new Emulator(create());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                const {context, memory} = emulator;
                const {threadManager} = context;
                const caller = threadManager.create('Utility USB driver list', 0, 0x20, 0x2000);
                caller.start();
                const {clock} = threadManager;
                clock.leaveIdle();
                const {call} = syscallFixture(backend === 'interpreter', context, caller.state);
                const utility = (nid: number, id: number) => {
                    call('sceUtility', nid, id);
                    clock.advanceMicroseconds(26000);
                    while (clock.runDue()) { }
                    assert.equal(caller.waitingPromise, null);
                    return caller.state.V0 >>> 0;
                };
                const output = 0x08930100, name = output + 0x180;
                const list = () => {
                    for (let index = 0; index < 6; index++) memory.sw(output + index * 48, 48);
                    const count = call('sceUsb', 0x4E537366, 3, output, 6);
                    assert.ok(count <= 6);
                    return Array.from({length: count}, (_, index) => {
                        const record = output + index * 48;
                        return [memory.getPointerStream(record + 4, 32)!.readStringz(), memory.lwu(record + 36)];
                    });
                };
                const expectList = (drivers: [string, number][]) => assert.equal(JSON.stringify(list()), JSON.stringify(drivers));
                const mic = 'USBMicDriver', pspcm = 'USBPSPCommunicationDriver', gps = 'USBGps_Driver';
                memory.getPointerStream(name, 32)!.writeStringz(mic);
                const state = (library: string) => call(library, 0x112CC951, name);
                assert.equal(utility(0x0D5BC6D2, 3), 0);
                expectList([[mic, 2]]);
                assert.equal(state('sceUsb'), 2);
                assert.equal(utility(0x2A2B3DE0, 0x0200), 0);
                assert.equal(utility(0x2A2B3DE0, 0x0201), 0);
                expectList([[mic, 2], [pspcm, 2]]);
                assert.equal(call('sceUsb', 0xAE5DE6AF, name, 0, 0), 0);
                assert.equal(state('sceUsb_driver'), 1);
                expectList([[mic, 1], [pspcm, 2]]);
                assert.equal(call('sceUsb', 0xC2464FA0, name, 0, 0), 0);
                expectList([[pspcm, 2], [mic, 2]]);
                assert.equal(utility(0xF64910F0, 3), 0);
                expectList([[pspcm, 2], [mic, 2]]);
                assert.equal(utility(0xE49BFE92, 0x0201), 0);
                assert.equal(state('sceUsb_driver'), SceKernelErrors.ERROR_USB_DRIVER_NOT_FOUND);
                assert.equal(call('sceUsb', 0x112CC951, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                memory.sb(name + 0x40, 0);
                assert.equal(call('sceUsb', 0x112CC951, name + 0x40), SceKernelErrors.ERROR_USB_DRIVER_NOT_FOUND);
                expectList([[pspcm, 2]]);
                assert.equal(utility(0x0D5BC6D2, 2), 0);
                assert.equal(utility(0x0D5BC6D2, 5), 0);
                assert.equal(utility(0x0D5BC6D2, 4), 0);
                expectList([[pspcm, 2], [gps, 2], ['USBCamDriver', 2], ['USBCamMicDriver', 2]]);
                assert.equal(utility(0xF64910F0, 5), 0);
                assert.equal(utility(0xF64910F0, 4), 0);
                assert.equal(utility(0xE49BFE92, 0x0200), 0);
                expectList([]);

                const descriptor = name + 0x40;
                memory.sw(descriptor, name);
                assert.equal(call('sceUsbBus_driver', 0xB1644BE7, descriptor), 0);
                assert.equal(utility(0x2A2B3DE0, 0x0201), 0);
                assert.equal(utility(0xE49BFE92, 0x0201), 0);
                expectList([[mic, 2]]);
                assert.equal(call('sceUsbBus_driver', 0xC1E2A540, descriptor), 0);
                expectList([]);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`enumerates and restores USB driver records in firmware order on ${backend}`, async () => {
            const emulator = new Emulator(create());
            emulator.cpuConfig.backend = backend;
            emulator.persistSaveStates = true;
            emulator.start();
            emulator.setPaused(true);
            try {
                const {context, memory} = emulator;
                const {threadManager} = context;
                const caller = threadManager.create('USB driver list', 0, 0x20, 0x2000);
                const callerId = caller.id = threadManager.threadUids.allocate(caller);
                const guest = () => syscallFixture(backend === 'interpreter', context, threadManager.threadUids.get(callerId)!.state).call;
                let call = guest();
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator['preparePersistedState'](Uint8Array.of(0x55, 0x53, 0x42, 0x4c).buffer);
                const output = 0x08930100, recordSize = 48, bus = output + 0x200;
                const drivers = [bus + 0x40, bus + 0xc0, bus + 0x140];
                const names = ['Alpha', 'Beta', 'abcdefghijklmnopqrstuvwxyz0123456789'];
                const usb = (nid: number, ...args: number[]) => call('sceUsb', nid, ...args);
                const list = (flags: number, count: number, address = output) => usb(0x4E537366, flags, address, count);
                const register = (address: number) => call('sceUsbBus_driver', 0xB1644BE7, address);
                const unregister = (address: number) => call('sceUsbBus_driver', 0xC1E2A540, address);
                const prepare = () => {
                    memory.memset(output, 0xa5, recordSize * 4);
                    for (let i = 0; i < 4; i++) memory.sw(output + recordSize * i, recordSize);
                };
                const expectRecord = (index: number, name: string, state: number) => {
                    const record = output + recordSize * index;
                    assert.equal(memory.lwu(record), recordSize);
                    assert.equal(memory.getPointerStream(record + 4, 32)!.readStringz(), name);
                    assert.equal(memory.lwu(record + 36), state);
                    assert.equal(memory.lwu(record + 40), 0xa5a5a5a5);
                    assert.equal(memory.lwu(record + 44), 0xa5a5a5a5);
                };
                prepare();
                assert.equal(list(4, 4), SceKernelErrors.ERROR_INVALID_FLAG);
                assert.equal(list(3, 1, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(list(3, -1), SceKernelErrors.ERROR_INVALID_POINTER);
                caller.state.insideInterrupt = true;
                assert.equal(list(3, 1), 0x80000030);
                caller.state.insideInterrupt = false;
                memory.sw(output + recordSize, 44);
                assert.equal(list(3, 4), SceKernelErrors.ERROR_INVALID_VALUE);
                assert.equal(memory.lbu(output + 4), 0xa5);

                memory.getPointerStream(bus)!.writeStringz('USBBusDriver');
                assert.equal(usb(0xAE5DE6AF, bus, 0, 0), 0);
                assert.equal(list(3, 0, 0), 0);
                for (const [index, driver] of drivers.entries()) {
                    const name = driver + 0x44;
                    memory.memset(driver, 0, 0x80);
                    memory.sw(driver, name);
                    memory.getPointerStream(name, 0x3c)!.writeStringz(names[index]);
                    assert.equal(register(driver), 0);
                }
                prepare();
                assert.equal(list(3, 1), 3);
                expectRecord(0, names[0], 2);
                assert.equal(memory.lbu(output + recordSize + 4), 0xa5);
                assert.equal(usb(0xAE5DE6AF, drivers[0] + 0x44, 0, 0), 0);
                assert.equal(usb(0xAE5DE6AF, drivers[1] + 0x44, 0, 0), 0);
                assert.equal(list(1, 0, 0), 2);
                assert.equal(list(2, 0, 0), 1);
                prepare();
                assert.equal(call('sceUsb_driver', 0x4E537366, 7, output, 4), 3);
                expectRecord(0, names[0], 1);
                expectRecord(1, names[1], 1);
                expectRecord(2, names[2].slice(0, 31), 2);
                expectRecord(3, '', 0);
                assert.equal(memory.lbu(output + 4 + names[0].length + 1), 0xa5);
                assert.equal(usb(0xC2464FA0, drivers[0] + 0x44, 0, 0), 0);
                prepare();
                assert.equal(list(3, 4), 3);
                expectRecord(0, names[1], 1);
                expectRecord(1, names[2].slice(0, 31), 2);
                expectRecord(2, names[0], 2);
                // This fixture uses player pause. The USB Utility test above exercises the scheduler delay.
                const interruptsEnabled = caller.state.IC;
                caller.state.IC = 0;
                assert.equal(call('sceUtility', 0x0D5BC6D2, 3), 0);
                caller.state.IC = interruptsEnabled;
                assert.equal(list(3, 4), 4);
                expectRecord(3, 'USBMicDriver', 2);
                await emulator.saveState(5);
                assert.equal(unregister(drivers[0]), 0);
                assert.equal(call('sceUtility', 0xF64910F0, 3), 0);
                assert.equal(list(3, 0, 0), 2);
                await emulator.loadState(5);
                call = guest();
                prepare();
                assert.equal(list(3, 4), 4);
                expectRecord(0, names[1], 1);
                expectRecord(1, names[2].slice(0, 31), 2);
                expectRecord(2, names[0], 2);
                expectRecord(3, 'USBMicDriver', 2);
                assert.equal(call('sceUtility', 0xF64910F0, 3), 0);
                assert.equal(list(3, 0, 0), 3);
            } finally {
                emulator.stop();
            }
        });
    }

    it('registers guest USB drivers and invokes their start and stop handlers', () => withCamera((emulator, usb) => {
        const {call, memory, state} = syscallFixture(false, emulator.context);
        const driver = 0x08830000, name = driver + 0x50, start = driver + 0x80, stop = driver + 0x90;
        memory.getPointerStream(name, 32)!.writeStringz('USBTestDriver');
        memory.sw(driver, name);
        memory.sw(driver + 0x38, start);
        memory.sw(driver + 0x3c, stop);
        memory.sw(start, 0x00851021); // addu v0, a0, a1
        memory.sw(start + 4, 0x03e00008);
        memory.sw(start + 8, 0);
        memory.sw(stop, 0x03801021); // addu v0, gp, zero
        memory.sw(stop + 4, 0x03e00008);
        memory.sw(stop + 8, 0);
        const register = (address: number) => call('sceUsbBus_driver', 0xB1644BE7, address);
        const unregister = (address: number) => call('sceUsbBus_driver', 0xC1E2A540, address);
        const startDriver = (size = 0, args = 0) => call('sceUsb', 0xAE5DE6AF, name, size, args);
        const stopDriver = () => call('sceUsb', 0xC2464FA0, name, 0, 0);
        assert.equal(register(0), 0x80243002);
        state.GP = 0;
        assert.equal(register(driver), 0);
        assert.equal(register(driver), 0x80243001);
        assert.equal(startDriver(2, -3), 0xFFFFFFFF);
        assert.equal(usb.isDriverStarted('USBTestDriver'), false);
        assert.equal(startDriver(), 0);
        assert.equal(usb.isDriverStarted('USBTestDriver'), true);
        assert.equal(unregister(driver), 0x80243001);
        state.GP = 0x08840000;
        assert.equal(stopDriver(), 0);
        assert.equal(usb.isDriverStarted('USBTestDriver'), false);
        assert.equal(unregister(driver), 0);
        assert.equal(unregister(driver), 0x80243005);

        memory.getPointerStream(name, 32)!.writeStringz('USBMicDriver');
        assert.equal(register(driver), 0);
        assert.equal(startDriver(2, -3), 0);
        assert.equal(usb.isDriverStarted('USBMicDriver'), true);
    }));

    it('reports the accessory status without treating browser media as authentication', () => withCamera((emulator, usb) => {
        const {call} = syscallFixture(false, emulator.context);
        const status = () => call('sceUsbAcc', 0x79A1C743);
        assert.equal(status(), 0x80243007);
        usb.sceUsbStart('USBBusDriver', 0, 0);
        emulator.setUsbHostConnection(true);
        assert.equal(status(), 0x80243007);

        usb.sceUsbStart('USBCamDriver', 0, 0);
        let cameraToken = 0;
        emulator.camera.onRequest = request => { cameraToken = request?.token ?? 0; };
        usb.sceUsbActivate(0x282);
        assert.equal(status(), 0x80243007);
        emulator.camera.receive({token: cameraToken, connected: true});
        assert.equal(status(), 0x80243701);
        usb.sceUsbStop('USBCamDriver', 0, 0);
        assert.equal(status(), 0x80243007);

        usb.sceUsbStart('USBMicDriver', 0, 0);
        let micToken = 0;
        emulator.microphone.onRequest = token => { micToken = token ?? 0; };
        usb.sceUsbActivate(0x25B);
        assert.equal(status(), 0x80243007);
        emulator.microphone.receive({token: micToken, connected: true});
        assert.equal(status(), 0x80243701);
        emulator.microphone.receive({token: micToken, connected: false});
        assert.equal(status(), 0x80243007);
    }));

    it('offers video only for the camera and reports the actual connection across restarts', () => withCamera((emulator, usb, cam) => {
        const port = emulator.camera;
        let token = 0;
        port.onRequest = request => token = request?.token ?? 0;
        assert.equal(usb.sceUsbGetState(), 0x80243007);
        usb.sceUsbStart('USBBusDriver', 0, 0);
        usb.sceUsbStart('USBCamDriver', 0, 0);
        usb.sceUsbActivate(0x1C8);
        assert.equal(token, 0);
        usb.sceUsbActivate(0x282);
        const old = token;
        assert.ok(old > 0);
        assert.equal(usb.sceUsbGetState(), 0x212);
        port.receive({token, connected: true});
        assert.equal(usb.sceUsbGetState(), 0x222);
        port.receive({token, connected: false});
        assert.equal(cam.sceUsbCamStopVideo(), 0);
        assert.equal(token, old);
        assert.equal(usb.sceUsbGetState(), 0x212);
        port.receive({token, connected: true});
        assert.equal(usb.sceUsbGetState(), 0x222);
        usb.sceUsbDeactivate(0x282);
        assert.equal(token, 0);
        assert.equal(usb.sceUsbGetState(), 0x112);
        usb.sceUsbActivate(0x282);
        port.receive({token: old, connected: true});
        assert.equal(usb.sceUsbGetState(), 0x212);
        assert.equal(cam.sceUsbCamStartVideo(), 0x80243901);
        usb.sceUsbStop('USBCamDriver', 0, 0);
        assert.equal(token, 0);
    }));

    it('preserves pending reads and writes only the camera buffer even when a frame is too large', () => withCamera((emulator, usb, cam) => {
        const memory = emulator.context.memory, port = emulator.camera;
        const params = 0x08810000, dest = params + 128;
        let token = 0;
        port.onRequest = request => {
            token = request?.token ?? 0;
            if (request?.format) {
                const {width, height, fps, maxBytes} = request.format;
                assert.equal([width, height, fps, maxBytes].join(), '480,272,30,32768');
            }
        };
        usb.sceUsbActivate(0x282);
        memory.getPointerU32Array(params, 48).set([48, 7, 6, 0, 128, 128, 64, 0, 0, 32768, 0, 0]);
        assert.equal(cam.sceUsbCamSetupVideo(params, 0, 0), 0);
        assert.equal(cam.sceUsbCamStartVideo(), 0);
        memory.memset(dest - 1, 16, 10);
        assert.equal(cam.sceUsbCamReadVideoFrame(0, 32), 0x80243907);
        assert.equal(cam.sceUsbCamReadVideoFrame(0x09FFFFFC, 32), 0x80243904);
        assert.equal(cam.sceUsbCamReadVideoFrame(dest, 8), 0);
        assert.equal(cam.sceUsbCamReadVideoFrame(dest + 4, 8), 0x80243909);
        assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 0x8024390E);
        port.receive({token, connected: true, jpeg: new Uint8Array([255, 216, 255, 217])});
        assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 4);
        assert.equal(cam.sceUsbCamGetReadVideoFrameSize(), 4);
        assert.equal(memory.getPointerU8Array(dest - 1, 6).join(), '16,255,216,255,217,16');
        assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 0x8024390C);
        assert.equal(cam.sceUsbCamReadVideoFrame(dest + 4, 2), 0);
        assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 0x8024390A);
        assert.equal(memory.lbu(dest + 6), 16);
        assert.equal(cam.sceUsbCamGetReadVideoFrameSize(), 0);
        cam.sceUsbCamReadVideoFrame(dest, 8);
        const streamingToken = token;
        cam.sceUsbCamStopVideo();
        assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 0);
        assert.equal(port.frame, undefined);
        assert.ok(token > streamingToken);
        port.receive({token: streamingToken, connected: false});
        assert.equal(port.connected, true);
        port.receive({token, connected: true, jpeg: Uint8Array.of(255, 216, 255, 217)});
        assert.equal(port.frame, undefined);
        usb.sceUsbDeactivate(0x282);
        assert.equal(token, 0);
        assert.equal(port.connected, false);
    }));

    it('clocks silent camera microphone reads in guest time with no host capture', () => withCamera((emulator, usb, cam) => {
        const context = emulator.context, memory = context.memory, params = 0x08810000, dest = params + 128;
        const clock = new KernelClock(() => {});
        // Adding a 40 ms timeout to this fractional timestamp rounds above
        // the time obtained by advancing exactly 40 ms of guest cycles.
        clock.advance(113_719);
        Object_definePropertyTemporarilly(context.threadManager, 'clock', {value: clock}, () => {
            memory.sw(params + 16, 11025);
            assert.equal(cam.sceUsbCamSetupMic(params, 0, 0), 0);
            cam.sceUsbCamStartMic();
            memory.memset(dest, 0xcc, 884);
            assert.equal(cam.sceUsbCamReadMic(dest, 882), 0);
            assert.equal(cam.sceUsbCamReadMic(dest, 882), 0x80243909);
            assert.equal(memory.lbu(dest + 881), 0);
            assert.equal(memory.lbu(dest + 882), 0xcc);
            clock.advanceMicroseconds(39999);
            assert.equal(cam.sceUsbCamPollReadMicEnd(), 0);
            clock.advanceMicroseconds(1);
            assert.equal(cam.sceUsbCamPollReadMicEnd(), 882);
            cam.sceUsbCamStopMic();
            assert.equal(cam.sceUsbCamGetMicDataLength(), 0);
        });
    }));

    it('restores a pending video read without restoring permission or accepting old host frames', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const context = emulator.context;
            context.symbolLookup = {getSymbolAt: () => null};
            const usb = context.moduleManager.getByName('sceUsb').getInstance(sceUsb)!;
            let token = 0;
            emulator.camera.onRequest = request => token = request?.token ?? 0;
            usb.sceUsbStart('USBCamDriver', 0, 0);
            usb.sceUsbActivate(0x282);
            const cam = context.usbCam!;
            const params = 0x08810000;
            context.memory.getPointerU32Array(params, 48).set([48, 2, 6, 0, 0, 0, 0, 0, 0, 32768, 0, 0]);
            cam.sceUsbCamSetupVideo(params, 0, 0);
            cam.sceUsbCamStartVideo();
            const old = token;
            const jpeg = new Uint8Array([255, 216, 255, 217]);
            emulator.camera.receive({token, connected: true, jpeg});
            cam.sceUsbCamReadVideoFrame(params + 128, 16);
            await emulator.saveState();
            assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), jpeg.length);
            await emulator.loadState();
            assert.ok(token > old);
            emulator.camera.receive({token: old, connected: true, jpeg});
            assert.equal(usb.sceUsbGetState(), 0x212);
            assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), 0x8024390E);
            emulator.camera.receive({token, connected: true, jpeg});
            assert.equal(cam.sceUsbCamPollReadVideoFrameEnd(), jpeg.length);
        } finally {
            emulator.stop();
        }
    });
});
import type {CameraRequest} from '../../src/core/camera';
