export function pspAutotestPair(test: string) {
    return /^(net\/(?:adhoc|inet)\/pair\/[\w-]+)_(?:host|client)$/.exec(test)?.[1];
}

export function selectPspAutotestShard(tests: readonly string[], shard?: string, skipNetwork = false) {
    if (skipNetwork) tests = tests.filter(test => !test.startsWith('net/'));
    if (shard === undefined) return tests;

    const match = /^(\d+)\/(\d+)$/.exec(shard);
    const index = Number(match?.[1]);
    const count = Number(match?.[2]);
    if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count) {
        throw new Error(`Invalid PSP autotest shard ${JSON.stringify(shard)}. Use a 1-based index/count.`);
    }

    // Round-robin across the catalog while keeping both consoles of each network test together.
    const groups = new Map<string, number>();
    const selected = tests.filter(test => {
        const group = pspAutotestPair(test) ?? test;
        const position = groups.get(group) ?? groups.size;
        groups.set(group, position);
        return position % count === index - 1;
    });
    if (selected.length === 0) throw new Error(`PSP autotest shard ${shard} is empty`);
    return selected;
}
