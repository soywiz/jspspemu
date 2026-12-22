import "../src/emu/global";
import {readdirSync, readFileSync} from "fs";
import {join} from "path";
import {Emulator} from "../src/emu/emulator";
import {loggerPolicies} from "../src/global/utils";
import {compareHle, readJpcsp, readPpsspp} from "./hle_reference";

function inventory(ppsspp: string, jpcsp: string) {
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
        return compareHle(tables, annotations, (library, nid) => modules.findByName(library)?.getByNid(nid)?.name);
    } finally {
        emulator.stop();
    }
}

const [ppsspp, jpcsp, ...flags] = process.argv.slice(2);
if (!ppsspp || !jpcsp || flags.some(flag => !/^(?:--module=.+|--all|--missing|--json)$/.test(flag))) {
    console.error('Usage: npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> [--module=NAME] [--all] [--missing] [--json]');
    process.exit(1);
}
const library = flags.find(flag => flag.startsWith('--module='))?.slice(9);
const rows = inventory(ppsspp, jpcsp).filter(row =>
    (flags.includes('--all') || row.candidate) && (!flags.includes('--missing') || !row.local) && (!library || row.library === library));

if (flags.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2));
} else {
    console.log('PPSSPP + has a handler, - null handler. Jpcsp + unmarked, - marked unimplemented. Registration does not verify behavior.');
    if (library) {
        console.log('NID\tPPSSPP\tJpcsp\tJSPspEmu');
        const label = (ref: typeof rows[number]['ppsspp']) => ref ? (ref.candidate ? '+' : '-') + ref.name : '';
        for (const row of rows) {
            const hex = '0x' + row.nid.toString(16).padStart(8, '0').toUpperCase();
            console.log([hex, label(row.ppsspp), label(row.jpcsp), row.local || 'missing'].join('\t'));
        }
    } else {
        console.log('Library\tPairs\tPPSSPP+\tJpcsp+\tResolved\tMissing');
    }
    const summary = (name: string, group: typeof rows) => {
        const resolved = group.filter(row => row.local).length;
        console.log([name, group.length, group.filter(row => row.ppsspp?.candidate).length,
            group.filter(row => row.jpcsp?.candidate).length, resolved, group.length - resolved].join('\t'));
    };
    if (!library) for (const name of new Set(rows.map(row => row.library))) summary(name, rows.filter(row => row.library === name));
    summary('Total', rows);
}
