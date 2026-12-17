import {assert, describe, it} from "./@microtest";
import {enabledPspAutotests} from "./pspautotests-enabled";
import {selectPspAutotestShard} from "./pspautotest-shard";

describe('PSP autotest shards', () => {
    const tests = ['gpu/first', 'net/adhoc/pair/basic_client', 'gpu/second', 'net/adhoc/pair/basic_host'];

    it('runs the entire list by default and keeps paired peers in the same shard', () => {
        assert.equal(selectPspAutotestShard(tests), tests);
        assert.equal(selectPspAutotestShard(tests, '1/2').join(','), 'gpu/first,gpu/second');
        assert.equal(selectPspAutotestShard(tests, '2/2').join(','), 'net/adhoc/pair/basic_client,net/adhoc/pair/basic_host');
    });

    it('runs each enabled test exactly once across the six integration shards', () => {
        const shards = Array.from({length: 6}, (_, i) => selectPspAutotestShard(enabledPspAutotests, `${i + 1}/6`));
        const cases = shards.flat();
        assert.equal(new Set(cases).size, enabledPspAutotests.length);
        assert.equal(cases.sort().join(','), enabledPspAutotests.slice().sort().join(','));
    });

    it('runs every non-network fixture exactly once across the six CI shards', () => {
        const cases = Array.from({length: 6}, (_, i) => selectPspAutotestShard(enabledPspAutotests, `${i + 1}/6`, true)).flat();
        const expected = enabledPspAutotests.filter(test => !test.startsWith('net/'));
        assert.equal(cases.sort().join(','), expected.sort().join(','));
        assert.equal(selectPspAutotestShard(tests, '2/2', true).join(','), 'gpu/second');
    });

    it('excludes slow fixtures and both peers of slow pairs from the default suite', () => {
        for (const test of ['net/adhoc/timing', 'net/adhoc/pair/timing_host', 'net/adhoc/pair/timing_client', 'gpu/texcolors/dxt5']) {
            assert.ok(!enabledPspAutotests.includes(test));
            assert.equal(selectPspAutotestShard([test])[0], test);
        }
        assert.ok(enabledPspAutotests.includes('net/adhoc/pair/basic_host'));
        assert.ok(enabledPspAutotests.includes('net/adhoc/pair/basic_client'));
    });

    it('rejects invalid and empty shards', async () => {
        for (const shard of ['0/2', '3/2', '1/0', 'invalid', '4/4']) {
            assert.ok(await assert.catchExceptionAsync(() => selectPspAutotestShard(tests, shard)) instanceof Error);
        }
    });
});
