import "../src/emu/global";
import {readdirSync, readFileSync} from "fs";
import {join} from "path";
import {Emulator} from "../src/emu/emulator";
import {loggerPolicies} from "../src/global/utils";
import {applyHleReviews, compareHle, pendingHle, readJpcsp, readPpsspp} from "./hle_reference";

function inventory(ppsspp: string, jpcsp: string, ledger: string | undefined, pending: boolean) {
    const cpp = join(ppsspp, 'Core/HLE');
    const java = join(jpcsp, 'src/jpcsp/HLE/modules');
    const tables = readPpsspp(readdirSync(cpp).sort().filter(file => file.endsWith('.cpp'))
        .map(file => readFileSync(join(cpp, file), 'utf8')));
    const annotations = readdirSync(java).sort().filter(file => file.endsWith('.java'))
        .flatMap(file => readJpcsp(file.slice(0, -5), readFileSync(join(java, file), 'utf8')));
    if (!tables.length || !annotations.length) throw new Error('Empty reference import list');

    loggerPolicies.disableAll = true;
    const emulator = new Emulator();
    emulator.start();
    try {
        const modules = emulator.context.moduleManager;
        const lookup = (library: string, nid: number) => {
            const fn = modules.findByName(library)?.getByNid(nid);
            return fn?.unimplemented ? {unimplemented: fn.name} : fn?.name;
        };
        const rows = compareHle(tables, annotations, lookup);
        if (ledger === undefined) return {rows};
        return {rows, reviewed: pending ? pendingHle(rows, ledger, lookup) : applyHleReviews(rows, ledger)};
    } finally {
        emulator.stop();
    }
}

const [ppsspp, jpcsp, ...flags] = process.argv.slice(2);
if (!ppsspp || !jpcsp || flags.some(flag => !/^(?:--module=.+|--all|--missing|--pending|--review|--json)$/.test(flag))) {
    console.error('Usage: npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> [--module=NAME] [--all] [--missing|--pending] [--review] [--json]');
    process.exit(1);
}
const library = flags.find(flag => flag.startsWith('--module='))?.slice(9);
const pending = flags.includes('--pending');
const ledger = pending || flags.includes('--review') ? readFileSync('docs/hle-reference-reviews.tsv', 'utf8') : undefined;
const {rows: compared, reviewed} = inventory(ppsspp, jpcsp, ledger, pending);
const includesRow = (row: typeof compared[number]) => (pending || flags.includes('--all') || row.candidate) &&
    (!flags.includes('--missing') || (!row.local && !row.unimplemented)) && (!library || row.library === library);
const rows = compared.filter(includesRow);
const hexNid = (nid: number) => '0x' + nid.toString(16).padStart(8, '0').toUpperCase();
const label = (ref: typeof rows[number]['ppsspp']) => ref ? (ref.candidate ? '+' : '-') + ref.name : '';
const localLabel = (row: typeof rows[number]) => row.local ??
    (row.unimplemented ? `[unimplemented] ${row.unimplemented}` : 'missing');

if (reviewed) {
    const filtered = reviewed.filter(includesRow);
    if (flags.includes('--json')) console.log(JSON.stringify(filtered, null, 2));
    else {
        const headers = ['Library', 'NID', 'PPSSPP', 'Jpcsp', 'JSPspEmu'];
        if (pending) headers.push('Implementation');
        console.log([...headers, 'Status', 'Evidence'].join('\t'));
        for (const row of filtered) {
            const columns = [row.library, hexNid(row.nid), label(row.ppsspp), label(row.jpcsp), localLabel(row)];
            if ('implementation' in row && typeof row.implementation === 'string') columns.push(row.implementation);
            console.log([...columns, row.review.status, row.review.evidence].join('\t'));
        }
    }
} else if (flags.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2));
} else {
    console.log('PPSSPP + has a handler, - null handler. Jpcsp + unmarked, - marked unimplemented. Registration does not verify behavior.');
    if (library) {
        console.log('NID\tPPSSPP\tJpcsp\tJSPspEmu');
        for (const row of rows) {
            console.log([hexNid(row.nid), label(row.ppsspp), label(row.jpcsp), localLabel(row)].join('\t'));
        }
    } else {
        console.log('Library\tPairs\tPPSSPP+\tJpcsp+\tResolved\tUnimplemented\tMissing');
    }
    const summary = (name: string, group: typeof rows) => {
        const resolved = group.filter(row => row.local).length;
        const unimplemented = group.filter(row => row.unimplemented).length;
        console.log([name, group.length, group.filter(row => row.ppsspp?.candidate).length,
            group.filter(row => row.jpcsp?.candidate).length, resolved, unimplemented, group.length - resolved - unimplemented].join('\t'));
    };
    if (!library) for (const name of new Set(rows.map(row => row.library))) summary(name, rows.filter(row => row.library === name));
    summary('Total', rows);
}
