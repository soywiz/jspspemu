import {MemoryAsyncStream, Stream} from "../src/global/stream";
import {downloadFileAsync} from "../src/global/async";
import {LoggerLevel, loggerPolicies} from "../src/global/utils";
import {difflib} from "../src/util/difflib";
import {Emulator} from "../src/emu/emulator";
import {MemoryVfs} from "../src/hle/vfs/vfs_memory";
import {UriVfs} from "../src/hle/vfs/vfs_uri";
import {describe, it} from "./@microtest";
import {enabledPspAutotests} from "./pspautotests-enabled";

const legacyRoot = 'data/pspautotests';
const upstreamRoot = 'data/pspautotests-disabled';
const legacyTests = [
    'cpu/cpu_alu/cpu_alu',
    'cpu/icache/icache',
    'cpu/lsu/lsu',
    'cpu/vfpu/colors',
    'cpu/vfpu/gum',
    'cpu/vfpu/matrix',
    'cpu/vfpu/vavg',
    'loader/bss/bss',
    'malloc/malloc',
    'misc/testgp',
    'string/string',
    'threads/k0/k0',
];

const selector = '--psp-test=';
const selected = process.argv
    .filter(argument => argument.startsWith(selector))
    .map(argument => argument.slice(selector.length));
const timeoutMs = 15000;
const SequenceMatcher = difflib.SequenceMatcher as unknown as new (expected: string[], actual: string[]) => {
    get_opcodes(): Array<[string, number, number, number, number]>;
};

function normalizeOutput(text: string) {
    return text.replace(/(\r\n|\r)/g, '\n').replace(/[\r\n\s]+$/gm, '');
}

function compareOutput(output: string, expected: string) {
    output = normalizeOutput(output);
    expected = normalizeOutput(expected);
    if (output === expected) return;

    const actualLines = difflib.stringAsLines(output);
    const expectedLines = difflib.stringAsLines(expected);
    const diffs: string[] = [];
    const changes = new SequenceMatcher(expectedLines, actualLines).get_opcodes();
    for (const [tag, expectedStart, expectedEnd, actualStart, actualEnd] of changes) {
        if (tag === 'equal') continue;
        diffs.push(
            `Expected from line ${expectedStart + 1}:`,
            ...expectedLines.slice(expectedStart, Math.min(expectedEnd, expectedStart + 5)),
            `Actual from line ${actualStart + 1}:`,
            ...actualLines.slice(actualStart, Math.min(actualEnd, actualStart + 5)),
        );
        if (diffs.length >= 24) break;
    }
    throw new Error(`PSP output differs from the reference.\n${diffs.join('\n')}`);
}

async function runPspAutotest(root: string, name: string) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some(part => part === '..' || part === '.')) {
        throw new Error(`Invalid PSP autotest path: ${name}`);
    }

    const basePath = `${root}/tests/${name}`;
    const [executable, reference] = await Promise.all([
        downloadFileAsync(basePath + '.prx'),
        downloadFileAsync(basePath + '.expected'),
    ]);
    const expected = Stream.fromArrayBuffer(reference).readString(reference.byteLength);
    const emulator = new Emulator();
    if (process.argv.includes('--wasm')) emulator.cpuConfig.backend = 'wasm';
    else emulator.interpreted = process.argv.includes('--interpreted');

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const run = async () => {
            await emulator.loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(executable), basePath + '.prx');
            const mount = new MemoryVfs();
            emulator.fileManager.mount('disc0', mount);
            emulator.fileManager.mount('umd0', mount);
            if (root === upstreamRoot) emulator.fileManager.mount('host0', new UriVfs(root));
            return await emulator.context.threadManager.waitExitGameAsync();
        };
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`PSP autotest timed out after ${timeoutMs / 1000}s`)), timeoutMs);
        });
        const exitCode = await Promise.race([run(), timeout]);
        if (exitCode !== 0) throw new Error(`PSP autotest exited with code ${exitCode}`);
        compareOutput(emulator.emulatorVfs.output, expected);
        if (emulator.emulatorVfs.screenshot !== null) throw new Error('Screenshot comparison is required');
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        emulator.stop();
    }
}

loggerPolicies.setNameMinLoggerLevel("elf.psp", LoggerLevel.ERROR);
describe('pspautotests', () => {
    if (!selected.length) {
        describe('legacy', () => {
            for (const name of legacyTests) it(name, () => runPspAutotest(legacyRoot, name));
        });
    }
    describe('upstream', () => {
        for (const name of selected.length ? selected : enabledPspAutotests) {
            it(name, () => runPspAutotest(upstreamRoot, name));
        }
    });
});
