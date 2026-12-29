// Source inventory only. A non-null function or an unmarked annotation is a
// candidate for review, not evidence that a call behaves like PSP hardware.
interface Reference {
    library: string;
    nid: number;
    name: string;
    candidate: boolean;
}

type HleLookup = (library: string, nid: number) => string | {unimplemented: string} | undefined;

function byLibraryAndNid(a: Pick<Reference, 'library' | 'nid'>, b: Pick<Reference, 'library' | 'nid'>) {
    return a.library.localeCompare(b.library, 'en') || a.nid - b.nid;
}

function stripComments(text: string) {
    return text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, value => value[0] === '"' ? value : ' ');
}

function* matches(pattern: RegExp, text: string) {
    let match;
    while ((match = pattern.exec(text))) yield match;
}

export function readPpsspp(files: string[]): Reference[] {
    const source = files.map(stripComments).join('\n');
    const tables = new Map<string, string>();
    for (const [, name, body] of matches(/\bHLEFunction\s+(\w+)\s*\[\s*\]\s*=\s*\{([\s\S]*?)\}\s*;/g, source)) {
        tables.set(name, body);
    }
    const entries: Reference[] = [];
    // Some tables are registered twice, others via moduleList in HLETables.cpp.
    const registration = /(?:RegisterHLEModule\s*\(|\{)\s*"([^"]+)"\s*,\s*(?:ARRAY_SIZE|std::size)\s*\(\s*\w+\s*\)\s*,\s*(\w+)/g;
    for (const [, library, table] of matches(registration, source)) {
        if (library === 'FakeSysCalls') continue;
        const body = tables.get(table);
        if (body === undefined) throw new Error('Missing HLE table ' + table);
        for (const [, row] of matches(/\{\s*(0[xX][\da-fA-F]+[^{}]*)\}/g, body)) {
            const fields = /^(0[xX][\da-fA-F]+)\s*,\s*([^"]+?)\s*,\s*"([^"]+)"/.exec(row);
            if (!fields) throw new Error('Unrecognized ' + table + ' row ' + row);
            const [, nid, handler, name] = fields;
            entries.push({library, nid: Number(nid), name, candidate: !/^(?:nullptr|NULL|0)$/.test(handler.trim())});
        }
    }

    const aliases = /\bhleKernelNids\s*\[\s*\]\s*=\s*\{([\s\S]*?)\}\s*;/.exec(source);
    if (aliases) {
        for (const [, library, row] of matches(/\{\s*"([^"]+)"\s*,\s*\{([^}]+)\}/g, aliases[1])) {
            const [current, ...older] = row.split(',').map(Number);
            const original = entries.find(entry => entry.library === library && entry.nid === current);
            if (original) for (const nid of older) if (nid) entries.push({...original, nid});
        }
    }
    return entries;
}

export function readJpcsp(module: string, file: string): Reference[] {
    const entries: Reference[] = [];
    const annotations: string[] = [];
    let candidate = true;
    const tokens = /@HLEUnimplemented\b|@HLEFunction\s*\(([^)]*)\)|\bpublic\s+(?:(?:static|final|synchronized)\s+)*[\w[\]]+\s+(\w+)\s*\(/g;
    for (const [token, args, method] of matches(tokens, stripComments(file))) {
        if (token === '@HLEUnimplemented') candidate = false;
        else if (args !== undefined) annotations.push(args);
        else {
            for (const annotation of annotations) {
                const id = /\bnid\s*=\s*(0[xX][\da-fA-F]+)/.exec(annotation);
                if (!id) continue; // Internal, symbolic syscall numbers.
                const library = /\bmoduleName\s*=\s*"([^"]+)"/.exec(annotation)?.[1] || module;
                const name = /\bfunctionName\s*=\s*"([^"]+)"/.exec(annotation)?.[1] || method;
                entries.push({library, nid: Number(id[1]), name, candidate});
            }
            annotations.length = 0;
            candidate = true;
        }
    }
    if (annotations.length) throw new Error('Unmatched HLE annotations in ' + module);
    return entries;
}

export function compareHle(ppsspp: Reference[], jpcsp: Reference[], lookup: HleLookup) {
    const key = (entry: Reference) => entry.library + '/' + entry.nid;
    const byId = (entries: Reference[]) => {
        const map = new Map<string, Reference>();
        for (const entry of entries) if (!map.get(key(entry))?.candidate) map.set(key(entry), entry);
        return map;
    };
    const cpp = byId(ppsspp), java = byId(jpcsp);
    return Array.from(new Set([...cpp.keys(), ...java.keys()]), id => {
        const ppsspp = cpp.get(id) ?? null, jpcsp = java.get(id) ?? null;
        const {library, nid} = ppsspp ?? jpcsp!;
        const candidate = !!(ppsspp?.candidate || jpcsp?.candidate);
        const registered = lookup(library, nid);
        const local = typeof registered === 'string' ? registered : null;
        const unimplemented = typeof registered === 'object' ? registered.unimplemented : null;
        return {library, nid, ppsspp, jpcsp, candidate, local, unimplemented};
    }).sort(byLibraryAndNid);
}

type HleReview = {status: string, evidence: string};

function readHleReviews(ledger: string) {
    const reviews = new Map<string, {library: string, nid: number, review: HleReview}>();
    const [header, ...lines] = ledger.trimEnd().split(/\r?\n/);
    if (header !== 'Library\tNID\tStatus\tEvidence') throw new Error('Invalid HLE review header');
    for (const [index, line] of lines.entries()) {
        const [library, nid, status, evidence, extra] = line.split('\t');
        if (!library || !/^0x[\da-f]{8}$/i.test(nid) || !status || !evidence || extra !== undefined) {
            throw new Error(`Invalid HLE review on line ${index + 2}`);
        }
        const key = `${library}/${Number(nid)}`;
        if (reviews.has(key)) throw new Error(`Duplicate HLE review for ${library}/${nid}`);
        reviews.set(key, {library, nid: Number(nid), review: {status, evidence}});
    }
    return reviews;
}

function applyReviews(rows: ReturnType<typeof compareHle>, reviews: ReturnType<typeof readHleReviews>) {
    return rows.map(row => ({...row, review: reviews.get(`${row.library}/${row.nid}`)?.review ?? {
        status: row.unimplemented ? 'Unimplemented registration' :
            row.local ? 'Registration only' : row.candidate ? 'Candidate awaiting review' : 'Reference declares unimplemented',
        evidence: '',
    }}));
}

export function applyHleReviews(rows: ReturnType<typeof compareHle>, ledger: string) {
    return applyReviews(rows, readHleReviews(ledger));
}

export function pendingHle(rows: ReturnType<typeof compareHle>, ledger: string, lookup: HleLookup) {
    const reviews = readHleReviews(ledger);
    const pendingLocal = (review: HleReview) => review.status === 'Local placeholder' || review.status === 'Partial local behavior';
    const pending = applyReviews(rows, reviews).filter(row => row.unimplemented || (row.local ? pendingLocal(row.review) : row.candidate));
    const compared = new Set(rows.map(({library, nid}) => `${library}/${nid}`));
    for (const [key, {library, nid, review}] of reviews) {
        if (compared.has(key) || !pendingLocal(review)) continue;
        const registered = lookup(library, nid);
        if (registered) pending.push({library, nid, review, local: typeof registered === 'string' ? registered : null,
            unimplemented: typeof registered === 'object' ? registered.unimplemented : null,
            ppsspp: null, jpcsp: null, candidate: false});
    }
    return pending.sort(byLibraryAndNid).map(row => ({...row, implementation: 'Not implemented' as const}));
}
