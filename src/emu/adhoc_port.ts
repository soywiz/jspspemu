import type {AdhocEndpoint, AdhocNetwork, AdhocPeer, AdhocTransport, NetPacket} from '../hle/manager/net';

type Factory = (endpoint: AdhocEndpoint) => AdhocTransport;
type Command =
    | {kind: 'open', product: string, mac: Uint8Array, nickname: string}
    | {kind: 'stopScan' | 'stopWatch' | 'close'}
    | {kind: 'scan', id: number}
    | {kind: 'watch', id: number, group: string}
    | {kind: 'join', network: AdhocNetwork, create: boolean, byName: boolean}
    | {kind: 'send', packet: NetPacket, destination: Uint8Array};
type Reply =
    | {kind: 'scan', id: number, networks: AdhocNetwork[]}
    | {kind: 'watch', id: number, host: boolean}
    | {kind: 'network', network: AdhocNetwork}
    | {kind: 'peers', peers: AdhocPeer[]}
    | {kind: 'packet', packet: NetPacket};
type Envelope<T> = {session: number, message: T | {kind: 'ack', size: number}};

// A stalled CPU or page must not accumulate unbounded packet transfers.
// Charge small frames for their envelope as well. On overload drop the
// connection so the HLE sees a departure instead of a hole in a PTP stream.
function packetQueue(port: MessagePort, session: number, disconnect: () => void) {
    let pending = 0;
    return {
        acknowledge(size: number) { pending -= size; },
        send(message: Extract<Command | Reply, {packet: NetPacket}>) {
            const packet = message.packet;
            pending += packet.payload.byteLength + 256;
            if (pending > 1024 * 1024) return disconnect();
            // The HLE may retain a view of shared PSP RAM for retransmission.
            const payload = new Uint8Array(packet.payload);
            port.postMessage({session, message: {...message, packet: {...packet, payload}}}, [payload.buffer]);
        },
    };
}

function acknowledge(port: MessagePort, session: number, packet: NetPacket) {
    port.postMessage({session, message: {kind: 'ack', size: packet.payload.byteLength + 256}});
}

// The page owns the WebRTC resources, including cleanup if the CPU is terminated.
export function serveAdhoc(port: MessagePort, factory: Factory) {
    type Session = {
        transport?: AdhocTransport;
        queue: ReturnType<typeof packetQueue>;
        stopScan?: () => void;
        stopWatch?: () => void;
    };
    const sessions = new Map<number, Session>();
    function close(session: number) {
        const radio = sessions.get(session);
        sessions.delete(session);
        radio?.stopScan?.();
        radio?.stopWatch?.();
        radio?.transport?.close();
    }
    port.onmessage = ({data: {session, message}}: MessageEvent<Envelope<Command>>) => {
        const reply = (message: Reply) => {
            if (sessions.has(session)) port.postMessage({session, message});
        };
        if (message.kind === 'open') {
            if (sessions.has(session)) return;
            const queue = packetQueue(port, session, () => {
                reply({kind: 'peers', peers: []});
                close(session);
            });
            const radio: Session = {queue};
            sessions.set(session, radio);
            radio.transport = factory({
                product: message.product, nickname: message.nickname, mac: message.mac,
                network: network => reply({kind: 'network', network}),
                peers: peers => reply({kind: 'peers', peers}),
                packet: packet => { if (sessions.has(session)) queue.send({kind: 'packet', packet}); },
            });
            return;
        }
        const radio = sessions.get(session);
        const transport = radio?.transport;
        if (!radio || !transport) return;
        switch (message.kind) {
            case 'scan':
                radio.stopScan?.();
                radio.stopScan = transport.scan(networks => reply({kind: 'scan', id: message.id, networks}));
                break;
            case 'stopScan': radio.stopScan?.(); radio.stopScan = undefined; break;
            case 'watch':
                radio.stopWatch?.();
                radio.stopWatch = transport.watch(message.group, host => reply({kind: 'watch', id: message.id, host}));
                break;
            case 'stopWatch': radio.stopWatch?.(); radio.stopWatch = undefined; break;
            case 'join': transport.join(message.network, message.create, message.byName); break;
            case 'send':
                transport.send(message.packet, message.destination);
                acknowledge(port, session, message.packet);
                break;
            case 'ack': radio.queue.acknowledge(message.size); break;
            case 'close': close(session); break;
        }
    };
    return () => {
        port.onmessage = null;
        port.close();
        for (const session of sessions.keys()) close(session);
    };
}

export function workerAdhoc(port: MessagePort): Factory {
    let generation = 0;
    const sessions = new Map<number, (message: Envelope<Reply>['message']) => void>();
    port.onmessage = ({data}: MessageEvent<Envelope<Reply>>) => sessions.get(data.session)?.(data.message);
    return endpoint => {
        const session = ++generation;
        let scan: Parameters<AdhocTransport['scan']>[0] | undefined;
        let watch: Parameters<AdhocTransport['watch']>[1] | undefined;
        let joined = false, scanId = 0, watchId = 0;
        const post = (message: Command) => port.postMessage({session, message});
        function close() {
            if (!sessions.delete(session)) return;
            post({kind: 'close'});
        }
        const queue = packetQueue(port, session, () => {
            close();
            endpoint.peers([]);
        });
        sessions.set(session, message => {
            switch (message.kind) {
                case 'scan': if (message.id === scanId) scan?.(message.networks); break;
                case 'watch': if (message.id === watchId) watch?.(message.host); break;
                case 'network': endpoint.network(message.network); break;
                case 'peers': endpoint.peers(message.peers); break;
                case 'packet':
                    acknowledge(port, session, message.packet);
                    endpoint.packet(message.packet);
                    break;
                case 'ack': queue.acknowledge(message.size); break;
            }
        });
        post({kind: 'open', product: endpoint.product, mac: endpoint.mac, nickname: endpoint.nickname});
        return {
            scan(receive) {
                scan = receive;
                post({kind: 'scan', id: ++scanId});
                return () => { scan = undefined; post({kind: 'stopScan'}); };
            },
            watch(group, available) {
                watch = available;
                post({kind: 'watch', id: ++watchId, group});
                return () => { watch = undefined; post({kind: 'stopWatch'}); };
            },
            join(network, create, byName) {
                // NetManager also calls connectOnce before every send.
                if (joined) return;
                joined = true;
                post({kind: 'join', network, create, byName});
            },
            send(packet, destination) {
                if (sessions.has(session)) queue.send({kind: 'send', packet, destination: destination.slice()});
            },
            close,
        };
    };
}
