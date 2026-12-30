export function pspXmlTokens() {
    return /<!--[\s\S]*?-->|<\?xml\s[^?]*\?>|<((?:[^<>"']|"[^"<]*"|'[^'<]*')+)>|([^<]+)/gy;
}

export function readXmlAttributes(source: string) {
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
