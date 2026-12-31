const channel = 'jspspemu';

export async function receiveDeveloperCommand(api: Record<string, unknown>, parent: Pick<Window, 'postMessage'>,
                                              origins: ReadonlySet<string>, event: MessageEvent) {
    if (event.source !== parent || !origins.has(event.origin)) return;
    const request = event.data;
    if (!request || request.channel !== channel || request.type !== 'request') return;
    const {id, method, args = []} = request;
    if (!(Number.isSafeInteger(id) || (typeof id === 'string' && id.length > 0 && id.length <= 128))) return;
    const response = {channel, type: 'response', id};
    if (typeof method !== 'string' || !Array.isArray(args)) {
        parent.postMessage({...response, ok: false, error: 'Expected a method name and an argument array.'}, event.origin);
        return;
    }
    const command: unknown = Object.getOwnPropertyDescriptor(api, method)?.value;
    if (typeof command !== 'function') {
        parent.postMessage({...response, ok: false, error: 'Unknown JSPspEmu command.'}, event.origin);
        return;
    }
    try {
        const result = await Reflect.apply(command, api, args);
        const transfer = method === 'snapshot' && result instanceof ArrayBuffer ? [result] : [];
        parent.postMessage({...response, ok: true, result}, event.origin, transfer);
    } catch (error) {
        parent.postMessage({...response, ok: false, error: error instanceof Error ? error.message : String(error)}, event.origin);
    }
}

export function installDeveloperBridge(api: Record<string, unknown>, allowedOrigins: readonly string[], page = window) {
    const parent = page.parent;
    if (parent === page || page.origin === 'null') return;
    const origins = new Set([page.origin, ...allowedOrigins]);
    page.addEventListener('message', event => void receiveDeveloperCommand(api, parent, origins, event));
}
