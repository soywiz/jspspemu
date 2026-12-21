const fatShortPart = /^[A-Z0-9$%'_@~`!(){}^#&-]+$/;

function splitFatName(name: string) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ''];
}

function uppercaseFatPart(part: string) { return part.replace(/[a-z]/g, character => character.toUpperCase()); }

function mixedCase(part: string) { return /[A-Z]/.test(part) && /[a-z]/.test(part); }

export function plainFatName(name: string, hostFile = false) {
    const [base, extension] = splitFatName(name);
    const upperBase = uppercaseFatPart(base);
    // Files copied from a host use uppercase for both parts of an 8.3 name.
    const shortExtension = hostFile ? uppercaseFatPart(extension) : extension;
    if (name.endsWith('.') || base.length > 8 || extension.length > 3 || !fatShortPart.test(upperBase)) return;
    if (shortExtension && !fatShortPart.test(shortExtension)) return;
    if (mixedCase(base) || (hostFile && mixedCase(extension))) return;
    return shortExtension ? `${upperBase}.${shortExtension}` : upperBase;
}

export function fatAliasFormatter(name: string) {
    const [base, extension] = splitFatName(name);
    const clean = (part: string) => uppercaseFatPart(part).replace(/[ .]/g, '').replace(/[^A-Z0-9$%'_@~`!(){}^#&-]/g, '_');
    const stem = clean(base) || '_';
    const ext = clean(extension).slice(0, 3);
    return (serial: number) => {
        const suffix = `~${serial}`;
        return stem.slice(0, 8 - suffix.length) + suffix + (ext ? `.${ext}` : '');
    };
}

export function nextFatAlias(name: string, occupied: ReadonlySet<string | undefined>) {
    const format = fatAliasFormatter(name);
    for (let serial = 1; ; serial++) {
        const candidate = format(serial);
        if (!occupied.has(candidate)) return candidate;
    }
}
