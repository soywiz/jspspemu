import type {sceNetInet} from '../module/sceNetInet';
import {formatIPv4, type InetLan} from './inet_lan';

const dnsA = 1;
const dnsCname = 5;
const dnsPtr = 12;
const dnsInternet = 1;
const headerSize = 12;
const maxTcpMessageSize = 65535;

export function makeDnsQuery(id: number, hostname: string, reverse: boolean) {
    const name = reverse ? hostname.split('.').reverse().join('.') + '.in-addr.arpa' :
        hostname.toLowerCase().replace(/\.$/, '');
    const labels = name.split('.');
    if (name.length > 253 || labels.some(label => !/^[a-z0-9_-]{1,63}$/.test(label))) return;
    const type = reverse ? dnsPtr : dnsA;
    const packet = new Uint8Array(headerSize + name.length + 2 + 4);
    const header = new DataView(packet.buffer);
    header.setUint16(0, id);
    header.setUint16(2, 0x0100); // Recursion desired.
    header.setUint16(4, 1);
    let offset = headerSize;
    for (const label of labels) {
        packet[offset++] = label.length;
        for (const char of label) packet[offset++] = char.charCodeAt(0);
    }
    offset++; // Root label.
    header.setUint16(offset, type);
    header.setUint16(offset + 2, dnsInternet);
    return {id, name, type, packet};
}

function readName(packet: Uint8Array, offset: number) {
    const labels: string[] = [];
    let limit = packet.length;
    let next: number | undefined;
    let size = 0;
    while (offset < limit) {
        const length = packet[offset++];
        if (length === 0) return {text: labels.join('.').toLowerCase(), next: next ?? offset};
        if ((length & 0xc0) === 0xc0) {
            if (offset >= limit) return;
            const target = ((length & 0x3f) << 8) | packet[offset];
            // Compressed names point to an earlier name in the message.
            if (target < headerSize || target >= offset - 1) return;
            next ??= offset + 1;
            limit = offset - 1;
            offset = target;
            continue;
        }
        if (length > 63 || offset + length > limit || (size += length + 1) > 254) return;
        labels.push(String.fromCharCode(...packet.subarray(offset, offset + length)));
        offset += length;
    }
}

type DnsQuery = NonNullable<ReturnType<typeof makeDnsQuery>>;
type DnsReply = {retry: true; truncated?: true} | {value: string | null};

export function readDnsReply(packet: Uint8Array, query: DnsQuery, limit = 4096): DnsReply | undefined {
    if (packet.length < headerSize || packet.length > limit) return;
    const data = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const flags = data.getUint16(2);
    if (data.getUint16(0) !== query.id || (flags & 0xf800) !== 0x8000 || data.getUint16(4) !== 1) return;
    const question = readName(packet, headerSize);
    if (!question || question.text !== query.name || question.next + 4 > packet.length ||
        data.getUint16(question.next) !== query.type || data.getUint16(question.next + 2) !== dnsInternet) return;
    if (flags & 0x0200) return {retry: true, truncated: true};
    const code = flags & 0xf;
    if (code === 3) return {value: null}; // NXDOMAIN.
    if (code !== 0) return {retry: true};

    const aliases = new Map<string, string>();
    const answers = new Map<string, string>();
    const answerCount = data.getUint16(6);
    let offset = question.next + 4;
    for (let index = 0; index < answerCount; index++) {
        const owner = readName(packet, offset);
        if (!owner || owner.next + 10 > packet.length) return;
        const type = data.getUint16(owner.next);
        const cls = data.getUint16(owner.next + 2);
        const length = data.getUint16(owner.next + 8);
        const start = owner.next + 10;
        offset = start + length;
        if (offset > packet.length) return;
        if (cls !== dnsInternet) continue;
        if (type === dnsA && query.type === dnsA && length === 4) {
            if (!answers.has(owner.text)) answers.set(owner.text, formatIPv4(data.getUint32(start)));
        } else if (type === dnsCname || (type === dnsPtr && query.type === dnsPtr)) {
            const name = readName(packet, start);
            if (!name || name.next !== offset) return;
            if (type === dnsCname) aliases.set(owner.text, name.text);
            else if (!answers.has(owner.text)) answers.set(owner.text, name.text);
        }
    }
    let name = query.name;
    for (let index = 0; index <= aliases.size; index++) {
        const value = answers.get(name);
        if (value !== undefined) return {value};
        const next = aliases.get(name);
        if (next === undefined) break;
        name = next;
    }
    return {value: null};
}

export function exchangeDnsTcp(inet: sceNetInet, lan: InetLan, server: number, query: DnsQuery,
    done: (reply?: DnsReply) => void) {
    const request = new Uint8Array(2 + query.packet.length);
    new DataView(request.buffer).setUint16(0, query.packet.length);
    request.set(query.packet, 2);
    let response: Uint8Array | undefined;
    let responseOffset = 0;
    let lengthBytes = 0;
    let length = 0;
    let finished = false;
    const finish = (reply?: DnsReply) => {
        if (finished) return;
        finished = true;
        close?.(reply === undefined);
        done(reply);
    };
    const close = inet.openLanTcpClient(lan, server, 53, request, data => {
        if (finished) return;
        let offset = 0;
        while (lengthBytes < 2 && offset < data.length) {
            length = (length << 8) | data[offset++];
            lengthBytes++;
        }
        if (lengthBytes < 2) return;
        if (length < headerSize) return finish();
        response ??= new Uint8Array(length);
        const available = Math.min(data.length - offset, response.length - responseOffset);
        response.set(data.subarray(offset, offset + available), responseOffset);
        responseOffset += available;
        if (responseOffset === response.length) finish(readDnsReply(response, query, maxTcpMessageSize));
    }, () => finish());
    if (!close) return;
    return () => {
        if (finished) return;
        finished = true;
        close(true);
    };
}
