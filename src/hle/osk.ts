const enum OskInput {
    Digits = 1, Symbols = 2, Lower = 4, Upper = 8,
}

// The PSP reports capacity and the character limit in UTF-16 code units.
export function normalizeOskText(text: string, type: number, limit: number) {
    let result = '';
    for (let char of text) {
        if (char === '\0') break;
        if (type && !(type & ~0x0f)) {
            if (/[a-zA-Z]/.test(char)) {
                if (!(type & (OskInput.Lower | OskInput.Upper))) continue;
                if (!(type & OskInput.Lower)) char = char.toUpperCase();
                if (!(type & OskInput.Upper)) char = char.toLowerCase();
            } else if (/[0-9]/.test(char)) {
                if (!(type & OskInput.Digits)) continue;
            } else if (!(type & OskInput.Symbols) || !/[ -~]/.test(char)) continue;
        }
        if (result.length + char.length > limit) break;
        result += char;
    }
    return result;
}
