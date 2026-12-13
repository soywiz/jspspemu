import {describe, it} from "./@microtest";
import {enabledPspAutotests} from "./pspautotests-enabled";
import {runPspAutotest} from "./pspautotest-runner";

const selector = '--psp-test=';
const selected = process.argv
    .filter(argument => argument.startsWith(selector))
    .map(argument => argument.slice(selector.length));
const backend = process.argv.includes('--wasm') ? 'wasm' :
    process.argv.includes('--interpreted') ? 'interpreter' : 'javascript';

describe('pspautotests', () => {
    for (const name of selected.length ? selected : enabledPspAutotests) {
        it(name, () => runPspAutotest(name, backend));
    }
});
