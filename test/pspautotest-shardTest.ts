import {assert, describe, it} from "./@microtest";
import {selectPspAutotestShard} from "./pspautotest-shard";

describe('PSP autotest shards', () => {
    const tests = ['gpu/first', 'net/adhoc/pair/basic_client', 'gpu/second', 'net/adhoc/pair/basic_host'];

    it('runs the entire list by default and keeps paired peers in the same shard', () => {
        assert.equal(selectPspAutotestShard(tests), tests);
        assert.equal(selectPspAutotestShard(tests, '1/2').join(','), 'gpu/first,gpu/second');
        assert.equal(selectPspAutotestShard(tests, '2/2').join(','), 'net/adhoc/pair/basic_client,net/adhoc/pair/basic_host');
    });

    it('rejects invalid and empty shards', async () => {
        for (const shard of ['0/2', '3/2', '1/0', 'invalid', '4/4']) {
            assert.ok(await assert.catchExceptionAsync(() => selectPspAutotestShard(tests, shard)) instanceof Error);
        }
    });
});
