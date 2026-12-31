import {receiveDeveloperCommand} from '../src/ui/developer_bridge';
import {assert, describe, it} from './@microtest';

describe('Browser developer messages', () => {
    it('dispatches only explicit commands from an allowed parent window', async () => {
        const origin = 'https://shell.example';
        const allowed = new Set([origin]);
        const replies: {message: any; origin: string; transfer?: Transferable[]}[] = [];
        const parent = {postMessage(message: unknown, origin: string, transfer?: Transferable[]) {
            replies.push({message, origin, transfer});
        }} as unknown as Window;
        const data = {channel: 'jspspemu', type: 'request', id: 'list-1', method: 'games'};
        const send = (payload: unknown, from = origin, source = parent) =>
            receiveDeveloperCommand(api, parent, allowed, {source, origin: from, data: payload} as MessageEvent);
        const snapshot = new ArrayBuffer(16);
        let opened: string | undefined;
        const api = {
            games: async () => ['Game A.chd'],
            open: async (name: string) => { opened = name; },
            snapshot: () => snapshot,
            restore: (state: ArrayBuffer) => { assert.equal(state.byteLength, 16); },
            profile: async () => { throw new Error('Already running.'); },
        };
        await send(data, 'https://different.example');
        await send(data, 'null');
        await send(data, origin, {} as Window);
        await send({...data, type: 'response'});
        await send({...data, id: []});
        assert.equal(replies.length, 0);

        await send(data);
        assert.equal(replies[0].origin, origin);
        assert.equal(replies[0].message.id, 'list-1');
        assert.equal(replies[0].message.result[0], 'Game A.chd');
        await send({...data, id: 2, method: 'open', args: ['Game A.chd']});
        assert.equal(opened, 'Game A.chd');
        assert.equal(replies[1].message.ok, true);
        await send({...data, method: 'snapshot'});
        assert.equal(replies[2].transfer?.[0], snapshot);
        await send({...data, method: 'restore', args: [snapshot]});
        assert.equal(replies[3].message.ok, true);
        await send({...data, method: 'constructor'});
        await send({...data, method: 'open', args: 'not an array'});
        await send({...data, method: 'profile'});
        assert.equal(replies.slice(4).map(reply => reply.message.ok).join(','), 'false,false,false');
        assert.equal(replies[6].message.error, 'Already running.');
    });
});
