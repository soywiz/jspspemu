import type {EmulatorContext} from '../../emu/context';
import type {Cancelable} from '../../global/utils';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {readHttpBody, readHttpResponse, type HttpInput} from '../manager/http_response';
import {formatIPv4, ssdpMulticast, ssdpPort, type InetLan} from '../manager/inet_lan';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';
import type {sceNetInet} from './sceNetInet';

const gatewayType = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';
const searchDuration = 2_000_000;
const cacheDuration = 30_000_000;
const descriptionLimit = 32 * 1024;
const headerLimit = 8 * 1024;
const search = new TextEncoder().encode([
    'M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"',
    'MX: 1', `ST: ${gatewayType}`, '', '',
].join('\r\n'));

const enum UpnpStatus { Unchecked = 0, Unavailable = 1, Discovered = 2 }

interface Discovery {
    lan: InetLan;
    status: UpnpStatus;
    expires: number;
    cancel(): void;
}

const discoveries = new WeakMap<sceNetUpnp, Discovery>();
const infrastructureWatches = new WeakMap<sceNetUpnp, Cancelable>();

function descriptionLocation(response: Uint8Array, from: number) {
    if (response.length > 4096) return;
    const text = new TextDecoder().decode(response);
    const headerEnd = text.indexOf('\r\n\r\n');
    if (headerEnd < 0) return;
    const [status, ...headers] = text.slice(0, headerEnd).split('\r\n');
    if (!/^HTTP\/1\.[01] 200(?: |$)/.test(status)) return;
    const target = headers.find(line => /^st:/i.test(line));
    const location = headers.find(line => /^location:/i.test(line));
    if (target?.slice(3).trim().toLowerCase() !== gatewayType.toLowerCase() || !location) return;
    try {
        const url = new URL(location.slice(9).trim());
        // The relay serves the emulated LAN. Follow descriptions only on the replying peer.
        if (url.protocol === 'http:' && url.hostname === formatIPv4(from) && !url.username &&
            !url.password && !url.hash) return url;
    } catch { }
}

function hasGatewayService(description: string) {
    const xml = description.replace(/<!--[\s\S]*?-->/g, '');
    const gateway = /<deviceType>\s*urn:schemas-upnp-org:device:InternetGatewayDevice:[12]\s*<\/deviceType>/;
    if (!gateway.test(xml) || /<!DOCTYPE|<!\[CDATA\[/.test(xml)) return false;
    const services = /<service\b[^>]*>([\s\S]*?)<\/service>/g;
    for (let match: RegExpExecArray | null; (match = services.exec(xml));) {
        const service = match[1];
        if (/<serviceType>\s*urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:[12]\s*<\/serviceType>/.test(service) &&
            /<controlURL>\s*[^<\s]+\s*<\/controlURL>/.test(service)) return true;
    }
    return false;
}

function readDescription(inet: sceNetInet, lan: InetLan, from: number, url: URL) {
    const header = `GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`;
    const chunks: Uint8Array[] = [];
    let remaining = descriptionLimit + headerLimit;
    let receiveChunk: ((bytes: Uint8Array) => void) | undefined;
    let ended = false;
    const eof = new Uint8Array(0);
    const end = () => {
        ended = true;
        const receive = receiveChunk;
        receiveChunk = undefined;
        receive?.(eof);
    };
    const receive = () => {
        const chunk = chunks.shift();
        if (chunk || ended) return Promise.resolve(chunk ?? eof);
        return new Promise<Uint8Array>(resolve => { receiveChunk = resolve; });
    };
    const close = inet.openLanTcpClient(lan, from, Number(url.port || 80), new TextEncoder().encode(header), bytes => {
        if (ended) return;
        remaining -= bytes.length;
        if (remaining < 0) {
            end();
            return;
        }
        const resolve = receiveChunk;
        receiveChunk = undefined;
        if (resolve) resolve(bytes);
        else chunks.push(bytes);
    }, end);
    if (!close) return;
    const cancel = () => {
        chunks.length = 0;
        end();
        close(true);
    };
    const input: HttpInput = {pending: eof, eof: false};
    const valid = readHttpResponse(input, false, receive, {headerLimit}).then(async response => {
        if (response.status !== 200 || (response.contentLength ?? 0) > descriptionLimit) return false;
        const decoder = new TextDecoder();
        let length = 0, xml = '';
        while (response.mode !== 'complete') {
            const chunk = await readHttpBody(response, input, descriptionLimit - length + 1, receive);
            length += chunk.length;
            if (length > descriptionLimit || remaining < 0) return false;
            xml += decoder.decode(chunk, {stream: true});
        }
        return hasGatewayService(xml + decoder.decode());
    }).catch(() => false).finally(() => close(false));
    return {cancel, valid};
}

export class sceNetUpnp {
    private pool?: MemoryPartition;
    private started = false;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xE24220B5, 150)
    @I32 sceNetUpnpInit(@I32 size: number, @I32 _priority: number) {
        if (this.pool) return Errors.ERROR_ALREADY;
        if (size <= 0) return Errors.ERROR_INVALID_SIZE;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'UPnP pool');
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_OUT_OF_MEMORY;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x3432B2E5, 150)
    @I32 sceNetUpnpStart() {
        if (!this.pool) return Errors.ERROR_NOT_INITIALIZED;
        if (this.started) return Errors.ERROR_ALREADY;
        this.started = true;
        this.gatewayStatus();
        return 0;
    }

    @nativeFunction(0x27045362, 150)
    @I32 sceNetUpnpGetNatInfo(@U32 output: number) {
        if (!this.started) return Errors.ERROR_NOT_INITIALIZED;
        const {memory} = this.context;
        if ((output & 3) || !memory.isValidRange(output, 16)) return Errors.ERROR_INVALID_POINTER;
        memory.writeInt32(output, this.gatewayStatus());
        // STUN status, NAT type and IPv4 mapping remain unknown without a STUN service.
        memory.memset(output + 4, 0, 12);
        return 0;
    }

    @nativeFunction(0x3E32ED9E, 150)
    @I32 sceNetUpnpStop() {
        if (!this.started) return Errors.ERROR_NOT_INITIALIZED;
        this.stop();
        return 0;
    }

    @nativeFunction(0x540491EF, 150)
    @I32 sceNetUpnpTerm() {
        if (!this.pool) return Errors.ERROR_NOT_INITIALIZED;
        this.stop();
        this.pool.deallocate();
        this.pool = undefined;
        return 0;
    }

    private stop() {
        this.clearDiscovery();
        infrastructureWatches.get(this)?.cancel();
        infrastructureWatches.delete(this);
        this.started = false;
    }

    private clearDiscovery() {
        discoveries.get(this)?.cancel();
        discoveries.delete(this);
    }

    private gatewayStatus(): UpnpStatus {
        if (!infrastructureWatches.has(this)) {
            infrastructureWatches.set(this, this.context.netManager.onInfrastructureChanged(lan =>
                lan ? this.gatewayStatus() : this.clearDiscovery()));
        }
        const {lan, inet} = this.context.netManager;
        const clock = this.context.threadManager.clock;
        const previous = discoveries.get(this);
        if (previous && previous.lan === lan && lan.lease && clock.eventMicroseconds < previous.expires) return previous.status;
        this.clearDiscovery();
        if (!lan?.lease || !inet) return UpnpStatus.Unchecked;

        const checked = new Set<string>();
        const requests = new Set<() => void>();
        let closeUdp: (() => void) | undefined;
        let pending = true;
        const result: Discovery = {
            lan, status: UpnpStatus.Unchecked, expires: Infinity,
            cancel: () => {
                if (!pending) return;
                pending = false;
                timeout();
                closeUdp?.();
                for (const cancel of requests) cancel();
                requests.clear();
            },
        };
        const finish = (status: UpnpStatus) => {
            result.cancel();
            result.status = status;
            result.expires = clock.eventMicroseconds + cacheDuration;
        };
        const timeout = clock.schedule(searchDuration, () => finish(UpnpStatus.Unavailable));
        discoveries.set(this, result);
        const udp = inet.openLanDatagramClient(lan, packet => {
            if (!pending || checked.size >= 4) return;
            const url = descriptionLocation(packet.data, packet.from);
            if (!url || checked.has(url.href)) return;
            const request = readDescription(inet, lan, packet.from, url);
            if (!request) return;
            checked.add(url.href);
            requests.add(request.cancel);
            void request.valid.then(valid => {
                requests.delete(request.cancel);
                if (pending && valid) finish(UpnpStatus.Discovered);
            });
        }, () => this.clearDiscovery());
        closeUdp = udp?.close;
        if (!udp || !lan.send('udp', ssdpMulticast, udp.port, ssdpPort, search)) this.clearDiscovery();
        return UpnpStatus.Unchecked;
    }
}
