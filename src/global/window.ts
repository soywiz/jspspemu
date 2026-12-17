declare const global: any;

if (typeof global === 'undefined') {
    (globalThis as any).global = globalThis
}
if (typeof window === 'undefined') {
    (global as any).window = global
}
if (typeof self == 'undefined') {
    global.self = global
}
if (typeof navigator == 'undefined') {
    global.navigator = <any>{};
}
if (typeof window.atob === 'undefined' && typeof Buffer !== 'undefined') {
    window.atob = value => Buffer.from(value, 'base64').toString('binary');
}

export function ref() {
}
