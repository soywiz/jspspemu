import {pspXmlTokens, readXmlAttributes} from './psp_xml';

export function gameUpdateVersion(value: string) {
    const parts = /^(\d{1,2})\.(\d{2})$/.exec(value);
    return parts ? Number(parts[1]) * 100 + Number(parts[2]) : undefined;
}

export function readLatestGameUpdate(xml: string, title: string) {
    const tokens = pspXmlTokens();
    const path: string[] = [];
    let seenRoot = false, latest = 0;
    while (tokens.lastIndex < xml.length) {
        const token = tokens.exec(xml);
        if (!token) return;
        const [, tag, content] = token;
        if (content !== undefined) {
            if (path.length < 3 && content.trim()) return;
            continue;
        }
        if (tag === undefined) continue;
        if (tag.startsWith('/')) {
            if (path.pop() !== tag.slice(1).trimEnd()) return;
            continue;
        }
        const empty = tag.endsWith('/');
        const element = empty ? tag.slice(0, -1) : tag;
        const name = /^[A-Za-z_][\w.:-]*(?=\s|$)/.exec(element)?.[0];
        const attributes = name && readXmlAttributes(element.slice(name.length));
        if (!name || !attributes) return;
        switch (path.length) {
            case 0:
                if (seenRoot || name !== 'titlepatch' || attributes.get('titleid') !== title || attributes.get('status') !== 'alive') return;
                seenRoot = true;
                break;
            case 1:
                if (name !== 'tag') return;
                break;
            case 2: {
                if (name !== 'package') return;
                const version = gameUpdateVersion(attributes.get('version') ?? '');
                if (version === undefined) return;
                latest = Math.max(latest, version);
                break;
            }
        }
        if (!empty) path.push(name);
    }
    if (seenRoot && !path.length) return latest;
}
