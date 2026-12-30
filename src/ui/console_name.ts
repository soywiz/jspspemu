export const consoleNameKey = 'jspspemu.consoleName';
// Match the Game Sharing name field and leave room for UTF-8 in the PSP's 128-byte fields.
export const consoleNameLimit = 32;

export function normalizeConsoleName(value: string) {
    const name = value.trim();
    return name && name.length <= consoleNameLimit && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name) ? name : undefined;
}

export function loadConsoleName(storage: Pick<Storage, 'getItem' | 'setItem'>) {
    const saved = normalizeConsoleName(storage.getItem(consoleNameKey) ?? '');
    if (saved) return saved;
    const name = 'Player' + String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
    storage.setItem(consoleNameKey, name);
    return name;
}
