import {Emulator} from '../../src/emu/emulator';
import {waitAsync} from '../../src/global/async';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import type {PublicResourceResponse} from '../../src/hle/module/sceHttp';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP Game Update', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`validates and cancels update checks through guest imports on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, netManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const worker = threadManager.create('Game Update worker', 0, 0x20, 0x4000);
                const control = threadManager.create('Game Update control', 0, 0x21, 0x4000);
                const {call, memory} = syscallFixture(emulator.interpreted, context, worker.state);
                const controlCall = syscallFixture(emulator.interpreted, context, control.state).call;
                const update = (nid: number, ...args: number[]) => controlCall('sceGameUpdate', nid, ...args);
                const init = (mode = 0) => update(0xCBE69FB3, mode);
                const abort = () => update(0x5F5D98A6);
                const term = () => update(0xBB4B68DE);
                const run = (output: number) => call('sceGameUpdate', 0x596AD78C, output);
                const output = 0x08830000, marker = 0xA1B2C3D4;
                const reset = () => {
                    memory.sw(output, 16);
                    for (let offset = 4; offset <= 16; offset += 4) memory.sw(output + offset, marker);
                };
                const untouched = () => {
                    assert.equal(memory.lwu(output), 16);
                    for (let offset = 4; offset <= 16; offset += 4) assert.equal(memory.lwu(output + offset), marker);
                };
                const settle = async () => {
                    for (let i = 0; worker.waitingPromise && i < 30; i++) await waitAsync(0);
                    assert.equal(worker.waitingPromise, null);
                    return worker.state.V0 >>> 0;
                };
                assert.equal(term(), 0x80560001);
                assert.equal(abort(), 0x80560001);
                assert.equal(run(output), 0x80560001);
                assert.equal(init(1), 0x80560003);
                assert.equal(init(), 0);
                assert.equal(init(), 0x80560002);
                assert.equal(run(output), 0x80560003);
                reset();
                assert.equal(run(output + 1), 0x80560003);
                assert.equal(run(output), 0x80560003);
                context.gameParameters = {
                    product: 'UCES01421', appVersion: '1.02', parental: 0, savedataId: '',
                    bootable: 1, opnssmpVersion: 0, firmwareVersion: '',
                };

                // The normal network path returns a connection error without a DNS lease.
                run(output);
                assert.equal(await settle(), 0x80560006);
                untouched();

                const http = context.http!;
                let respond!: (result: PublicResourceResponse) => void;
                let canceled = 0;
                http.getPublicResourceResponse = (url, _agent, limit, timeout) => {
                    assert.equal(url.href, 'https://a0.ww.np.dl.playstation.net/tpl/np/UCES01421/UCES01421-ver.xml');
                    assert.equal(limit, 65536);
                    assert.ok(timeout > 0);
                    const response = new Promise<PublicResourceResponse>(resolve => { respond = resolve; });
                    return {response, owner: netManager.inet!, cancel: () => { canceled++; respond({error: Errors.ERROR_HTTP_ABORTED}); }};
                };
                const check = (reply: PublicResourceResponse) => {
                    run(output);
                    assert.ok(worker.waitingPromise);
                    respond(reply);
                    return settle();
                };
                const manifest = (body: string, title = 'UCES01421') => ({
                    status: 200,
                    bytes: new TextEncoder().encode(`<?xml version="1.0"?><titlepatch status="alive" titleid="${title}">${body}</titlepatch>`),
                });
                assert.equal(await check({status: 404}), 0x80560008);
                assert.equal(await check({error: Errors.ERROR_HTTP_SSL}), 0x80560006);
                assert.equal(await check(manifest('', 'UCES00000')), 0x80560009);
                assert.equal(await check(manifest('<tag><package version="unknown"/></tag>')), 0x80560009);
                assert.equal(await check(manifest('<tag><package version="01.03"/></tag>')), Errors.ERROR_NOT_SUPPORTED);
                untouched();
                assert.equal(await check(manifest('<tag><package version="01.02"><paramsfo><TITLE>PSP</TITLE></paramsfo></package></tag>')), 0);
                assert.equal(memory.lwu(output), 16);
                assert.equal(memory.lwu(output + 4), 0);
                assert.equal(memory.lwu(output + 8), 0);
                assert.equal(memory.lwu(output + 12), 0);
                assert.equal(memory.lwu(output + 16), marker);

                reset();
                run(output);
                assert.ok(worker.waitingPromise);
                assert.equal(update(0x596AD78C, output), 0x8056000B);
                assert.equal(term(), 0x8056000B);
                assert.equal(abort(), 0);
                assert.equal(abort(), 0);
                assert.equal(canceled, 1);
                assert.equal(await settle(), 0x8056000C);
                untouched();
                assert.equal(await check(manifest('')), 0);
                assert.equal(term(), 0);
                assert.equal(run(output), 0x80560001);
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});
