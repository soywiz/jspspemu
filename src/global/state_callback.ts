interface StateCallback {
    name: string;
    parameters: () => unknown;
}

const implementations = new Map<string, (parameters: any, ...args: any[]) => unknown>();
const callbacks = new WeakMap<object, StateCallback>();
const prototypes = new Map<string, object>();
const prototypeNames = new WeakMap<object, string>();
const typePreparations = new Map<string, () => Promise<unknown>>();

export function registerStateCallback<P, A extends unknown[], R>(name: string, run: (parameters: P, ...args: A) => R) {
    if (implementations.has(name)) throw new Error(`Duplicate state callback '${name}'`);
    implementations.set(name, run);
    return (parameters: P) => restoreStateCallback(name, () => parameters) as (...args: A) => R;
}

export function restoreStateCallback(name: string, parameters: () => unknown) {
    const run = implementations.get(name);
    if (!run) throw new Error(`Unknown state callback '${name}'`);
    const callback = (...args: unknown[]) => run(parameters(), ...args);
    callbacks.set(callback, {name, parameters});
    return callback;
}

export function getStateCallback(callback: object) { return callbacks.get(callback); }

export function registerStatePrototype(name: string, prototype: object, prepare?: () => Promise<unknown>) {
    if (prototypes.has(name) || prototypeNames.has(prototype)) throw new Error(`Duplicate state type '${name}'`);
    prototypes.set(name, prototype);
    prototypeNames.set(prototype, name);
    if (prepare) typePreparations.set(name, prepare);
}

export function registerStateTypes(namespace: string, types: Record<string, {prototype: object}>) {
    for (const [name, type] of Object.entries(types)) registerStatePrototype(`${namespace}.${name}`, type.prototype);
}

export function getStatePrototype(name: string) { return prototypes.get(name); }
export function getStateTypeName(prototype: object) { return prototypeNames.get(prototype); }
export function getStateTypePreparation(name: string) { return typePreparations.get(name); }
