import {describe, it} from "./@microtest";
import {enabledPspAutotests} from "./pspautotests-enabled";
import {runPspAutotest} from "./pspautotest-runner";
import {selectPspAutotestShard} from "./pspautotest-shard";

const selector = '--psp-test=';
const selected = process.argv
    .filter(argument => argument.startsWith(selector))
    .map(argument => argument.slice(selector.length));
const backend = process.argv.includes('--wasm') ? 'wasm' :
    process.argv.includes('--interpreted') ? 'interpreter' : 'javascript';
const shard = process.argv.find(argument => argument.startsWith('--shard='))?.slice('--shard='.length);
const tests = selectPspAutotestShard(selected.length ? selected : enabledPspAutotests, shard);

describe('pspautotests', () => {
    for (const name of tests) {
        it(name, () => runPspAutotest(name, backend));
    }
});
