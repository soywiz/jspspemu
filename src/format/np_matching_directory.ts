interface AgentEntry {
    id: number;
    host: string;
}

function readAttributes(source: string) {
    const attributes = new Map<string, string>();
    const attribute = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gy;
    source = source.trimEnd();
    while (attribute.lastIndex < source.length) {
        const match = attribute.exec(source);
        if (!match || attributes.has(match[1])) return;
        attributes.set(match[1], match[2] ?? match[3]);
    }
    return attributes;
}

function directoryNumber(value: string | undefined) {
    return value && /^\d{1,5}$/.test(value) && Number(value) <= 0xffff ? Number(value) : 0;
}

export function readMatchingDirectory(xml: string, title: string) {
    const tags = /<!--[\s\S]*?-->|<\?xml\s[^?]*\?>|<((?:[^<>"']|"[^"<]*"|'[^'<]*')+)>|([^<]+)/gy;
    const open: {name: string; agent?: AgentEntry}[] = [];
    const servers = new Set<number>();
    let seenRoot = false, foundTitle = false;
    while (tags.lastIndex < xml.length) {
        const token = tags.exec(xml);
        if (!token) return;
        const [, tag, text] = token;
        const parent = open[open.length - 1];
        if (text !== undefined) {
            if (!parent && text.trim()) return;
            if (parent?.agent) parent.agent.host += text;
        } else if (tag?.startsWith('/')) {
            if (!parent || tag.slice(1).trimEnd() !== parent.name) return;
            open.pop();
            if (parent.agent) {
                const host = parent.agent.host.trim();
                if (!host || host.length > 253 || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host)) return;
                servers.add(parent.agent.id);
            }
        } else if (tag !== undefined) {
            if (parent?.agent || (!parent && seenRoot)) return;
            seenRoot = true;
            const empty = tag.endsWith('/');
            const element = empty ? tag.slice(0, -1) : tag;
            const name = /^[A-Za-z_][\w.:-]*(?=\s|$)/.exec(element)?.[0];
            const attributes = name && readAttributes(element.slice(name.length));
            if (!name || !attributes) return;
            const entryTitle = attributes.get('titleid');
            if (entryTitle !== undefined) {
                if (entryTitle !== title && entryTitle !== title.slice(0, -3)) return;
                foundTitle = true;
            }
            if (name === 'agent-fqdn') {
                const id = directoryNumber(attributes.get('id'));
                if (!parent || empty || !id || !directoryNumber(attributes.get('port')) || !attributes.get('status')) return;
                open.push({name, agent: {id, host: ''}});
            } else if (!empty) {
                open.push({name});
            }
        }
    }
    if (!open.length && foundTitle && servers.size) return [...servers];
}
