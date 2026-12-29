import {assert, describe, it} from "../@microtest";
import {applyHleReviews, compareHle, pendingHle, readJpcsp, readPpsspp} from "../../utils/hle_reference";

describe('HLE reference import tables', () => {
    it('matches registered libraries, shared tables and firmware aliases, ignoring comments and zero placeholders', () => {
        const rows = readPpsspp([
            'const HLEFunction table[] = { {0X80000001, &WrapI_II<fn>, "fn"}, {0x02, nullptr, "missing"}, /* {0x03, fn, "unused"} */ };',
            'RegisterHLEModule("first", std::size(table), table); {"second", ARRAY_SIZE(table), table},',
            'int hleKernelNids[] = { {"first", {0x80000001, 0, 0x04}}, {"other", {0x80000001, 0x05}} };',
        ]);
        assert.equal(rows.length, 5);
        assert.equal(rows.filter(row => row.candidate).length, 3);
        assert.equal(rows.find(row => row.nid === 4)!.library, 'first');
    });

    it('keeps stacked firmware imports, module overrides and unimplemented markers distinct', () => {
        const java = readJpcsp('test', [
            '// @HLEFunction(nid = 0xff)',
            '@HLEFunction(nid = 0x10, version = 150)',
            '@HLEFunction(nid = 0x11, version = 660, moduleName = "other")',
            'public int read() { return 1; }',
            '@HLEUnimplemented @HLEFunction(nid = 0x12) public void write() {}',
            '@HLEFunction(nid = HLESyscallNid) public void internal() {}',
            '@HLEFunction(nid = 0x13) public int done() { return 1; }',
        ].join('\n'));
        assert.equal(java.length, 4);
        assert.equal(java[1].library, 'other');
        assert.equal(java[1].name, 'read');
        assert.equal(java[2].candidate, false);
        assert.equal(java[3].candidate, true);
    });

    it('joins on unsigned NID and library, retaining disagreements and lookup failures', () => {
        const cpp = readPpsspp(['HLEFunction tbl[] = { {0xFF000001, fn, "Fn"}, {0x2, nullptr, "none"} }; RegisterHLEModule("lib", ARRAY_SIZE(tbl), tbl);']);
        const java = readJpcsp('lib', '@HLEFunction(nid = 0xff000001) public int fn() {} @HLEFunction(nid = 0xff000001, moduleName = "other") public int fn() {}');
        const result = compareHle(cpp, java, (library, nid) => library === 'lib' && nid === 0xff000001 ? 'real' : undefined);
        assert.equal(result.length, 3);
        const row = result.find(entry => entry.local === 'real')!;
        assert.equal(row.ppsspp!.name, 'Fn');
        assert.equal(row.jpcsp!.name, 'fn');
        assert.equal(result.find(entry => entry.library === 'other')!.local, null);
        assert.equal(result.filter(entry => entry.candidate).length, 2);
    });

    it('reports reviewed placeholders by exact library and NID even when registered locally', () => {
        const source = readJpcsp('user', [
            '@HLEFunction(nid = 0xff000001) public int init() {}',
            '@HLEFunction(nid = 0xff000001, moduleName = "driver") public int start() {}',
            '@HLEUnimplemented @HLEFunction(nid = 0xff000002) public int missed() {}',
            '@HLEFunction(nid = 0xff000003) public int open() {}',
        ].join('\n'));
        const rows = compareHle([], source, (_, nid) => nid === 0xff000001 ? 'handler' : undefined);
        const reviewed = applyHleReviews(rows, 'Library\tNID\tStatus\tEvidence\r\nuser\t0xFF000001\tLocal placeholder\tThe handler returns success without changing state.\r\n');
        assert.equal(reviewed.find(row => row.library === 'driver')!.review.status, 'Registration only');
        assert.equal(reviewed.find(row => row.library === 'user' && row.nid === 0xff000001)!.review.status, 'Local placeholder');
        assert.equal(reviewed.find(row => row.nid === 0xff000002)!.review.status, 'Reference declares unimplemented');
        assert.equal(reviewed.find(row => row.nid === 0xff000003)!.review.status, 'Candidate awaiting review');
        assert.equal(rows[1].local, 'handler');
    });

    it('includes reviewed local placeholders and partial handlers in the pending list', () => {
        const source = readJpcsp('user', [
            '@HLEFunction(nid = 0x11) public int done() {}',
            '@HLEFunction(nid = 0x12) public int stub() {}',
            '@HLEFunction(nid = 0x13) public int missing() {}',
            '@HLEUnimplemented @HLEFunction(nid = 0x14) public int partial() {}',
            '@HLEUnimplemented @HLEFunction(nid = 0x15) public int unused() {}',
        ].join('\n'));
        const lookup = (library: string, nid: number) => {
            if (library === 'driver') return nid === 0x14 || nid === 0x17 ? 'driverHandler' : undefined;
            if (nid === 0x15) return {unimplemented: 'knownStub'};
            return nid === 0x13 ? undefined : 'handler';
        };
        const rows = compareHle([], source, lookup);
        const reviewed = pendingHle(rows, [
            'Library\tNID\tStatus\tEvidence',
            'user\t0x00000012\tLocal placeholder\tThe handler returns a fixed result.',
            'user\t0x00000014\tPartial local behavior\tThe handler processes one of two formats.',
            'driver\t0x00000014\tPartial local behavior\tThe driver export processes one of two formats.',
            'driver\t0x00000016\tPartial local behavior\tThis review is stale and the export is absent.',
            'driver\t0x00000017\tVerified local behavior\tThe driver export has working behavior.',
        ].join('\n'), lookup);
        assert.equal(reviewed.map(row => `${row.library}/${row.nid}`).join(','), 'driver/20,user/18,user/19,user/20,user/21');
        assert.ok(reviewed.every(row => row.implementation === 'Not implemented'));
        assert.equal(reviewed[0].local, 'driverHandler');
        assert.equal(reviewed[0].review.status, 'Partial local behavior');
        assert.equal(reviewed[0].jpcsp, null);
        assert.equal(reviewed[0].ppsspp, null);
        assert.equal(reviewed[1].local, 'handler');
        assert.equal(reviewed[2].local, null);
        assert.equal(reviewed[4].local, null);
        assert.equal(reviewed[4].unimplemented, 'knownStub');
        assert.equal(reviewed[4].review.status, 'Unimplemented registration');
    });
});
