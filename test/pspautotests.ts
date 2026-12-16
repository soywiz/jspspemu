import {describe, it} from "./@microtest";
import {enabledPspAutotests} from "./pspautotests-enabled";
import {pspAutotestPair, selectPspAutotestShard} from "./pspautotest-shard";
import {once} from "events";
import {createServer} from "http";
import {join} from "path";
import {Worker} from "worker_threads";
import {CpuBackend} from "../src/core/cpu/cpu_core";

const {connectToServer} = require("../utils/adhoc_server");

// Isolate the emulator globals and release generated code and WebGPU resources
// between tests. Each console in a pair has its own CPU, memory and scheduler.
async function runConsoles(names: string[], backend: CpuBackend, origin?: string) {
    const workers: Worker[] = [];
    try {
        await Promise.all(names.map(name => new Promise<void>((resolve, reject) => {
            const worker = new Worker(join(__dirname, 'pspautotest-worker.cjs'), {workerData: {name, backend, origin}});
            workers.push(worker);
            worker.once('message', ({error}) => error ? reject(new Error(name + '\n' + error)) : resolve());
            worker.once('error', reject);
            worker.once('exit', code => reject(new Error(`${name} exited prematurely with code ${code}`)));
        })));
    } finally {
        await Promise.all(workers.map(worker => worker.terminate()));
    }
}

async function runNetworkTest(names: string[], backend: CpuBackend) {
    const server = createServer();
    // Deno omits Origin on WebSocket upgrades. Only supply it for this loopback test server.
    server.on('upgrade', request => request.headers.origin ??= origin);
    const resolveName = (name: string, reverse: boolean) => !reverse && name === 'www.ppsspp.org' ? '192.0.2.40' : null;
    const relay = connectToServer(server, {resolveName});
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing relay address');
    const origin = 'http://127.0.0.1:' + address.port;
    try {
        await runConsoles(names, backend, origin);
    } finally {
        relay.close();
        server.close();
    }
}

const selector = '--psp-test=';
const selected = process.argv
    .filter(argument => argument.startsWith(selector))
    .map(argument => argument.slice(selector.length));
const backend = process.argv.includes('--wasm') ? 'wasm' :
    process.argv.includes('--interpreted') ? 'interpreter' : 'javascript';
const shard = process.argv.find(argument => argument.startsWith('--shard='))?.slice('--shard='.length);
export const includeMediaTests = !selected.length && (shard === undefined || shard.startsWith('1/'));
const tests = selectPspAutotestShard(selected.length ? selected : enabledPspAutotests, shard);

describe('pspautotests', () => {
    const pairs = new Set<string>();
    for (const name of tests) {
        const pair = pspAutotestPair(name);
        if (pair) {
            if (pairs.has(pair)) continue;
            pairs.add(pair);
            it(pair, () => runNetworkTest([pair + '_host', pair + '_client'], backend));
        } else if (name === 'net/inet/sizes' || name === 'net/inet/timing') {
            it(name, () => runNetworkTest([name], backend));
        } else {
            it(name, () => runConsoles([name], backend));
        }
    }
});
