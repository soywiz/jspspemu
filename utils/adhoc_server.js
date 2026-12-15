const {randomBytes} = require('node:crypto');
const {WebSocket, WebSocketServer} = require('ws');

const broadcast = '00:00:00:00:00:00';
const serverMac = 'ff:ff:ff:ff:ff:ff';
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/;

function allowedOrigin({origin, req}) {
    try {
        const url = new URL(origin);
        return (url.protocol === 'http:' || url.protocol === 'https:') &&
            (url.host === req.headers.host || url.hostname === 'jspspemu.com' || url.hostname === 'jspspemu.soywiz.com');
    } catch {
        return false;
    }
}

function randomMac() {
    const bytes = randomBytes(6);
    bytes[0] = (bytes[0] & 0xFC) | 2;
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(':');
}

function announcePeers(room) {
    const peers = [...room.peers.values()];
    for (const {socket, address} of peers) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        const payload = peers.filter(peer => peer.address !== address).map(({address, nickname}) => ({address, nickname}));
        socket.send(JSON.stringify({from: serverMac, type: 'peers', payload}));
    }
}

function connectToServer(server) {
    const relay = new WebSocketServer({
        server,
        path: '/adhoc',
        maxPayload: 1024 * 1024,
        verifyClient: allowedOrigin,
        handleProtocols: protocols => protocols.has('adhoc') ? 'adhoc' : false,
    });
    const rooms = new Map();

    relay.on('connection', (socket, request) => {
        socket.on('error', () => socket.terminate());
        const url = new URL(request.url, 'http://localhost');
        const product = url.searchParams.get('product') ?? '';
        if (!/^[0-9a-f]{0,32}$/.test(product)) {
            socket.close(1008, 'Invalid product');
            return;
        }
        if (url.searchParams.get('scan') === '1') {
            const networks = [...rooms.values()].filter(room => room.product === product && room.network.group).map(room => room.network);
            socket.send(JSON.stringify({from: serverMac, type: 'scan', payload: networks}));
            socket.close();
            return;
        }

        const group = url.searchParams.get('group') ?? '';
        const requestedBssid = url.searchParams.get('bssid');
        const wanted = url.searchParams.get('mac');
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group) ||
            (requestedBssid !== null && !macPattern.test(requestedBssid)) ||
            (wanted !== null && (!macPattern.test(wanted) || (parseInt(wanted.slice(0, 2), 16) & 3) !== 2))) {
            socket.close(1008, 'Invalid group or address');
            return;
        }
        const prefix = `${product}:${group}:`;
        const byName = requestedBssid === null || url.searchParams.get('joinByName') === '1';
        let existing = rooms.get(prefix + requestedBssid);
        if (!existing && byName) {
            existing = [...rooms.values()].find(room => room.product === product && room.network.group === group);
        }
        if (wanted !== null && existing?.peers.has(wanted)) {
            socket.close(1008, 'Address already in use');
            return;
        }

        let address = wanted ?? randomMac();
        while (existing?.peers.has(address)) address = randomMac();
        const bssid = existing?.network.bssid ?? requestedBssid ?? randomMac();
        const key = prefix + bssid;
        const channel = Number(url.searchParams.get('channel'));
        const room = existing ?? {
            product,
            peers: new Map(),
            network: {
                group,
                channel: [1, 6, 11].includes(channel) ? channel : 1,
                bssid,
            },
        };
        const nickname = (url.searchParams.get('nickname') ?? '').slice(0, 127);
        const peers = room.peers;
        rooms.set(key, room);
        peers.set(address, {socket, address, nickname});
        socket.send(JSON.stringify({from: serverMac, port: 0, type: 'setid', payload: address}));
        socket.send(JSON.stringify({from: serverMac, type: 'network', payload: room.network}));
        announcePeers(room);

        socket.on('message', (bytes, binary) => {
            if (binary) return;
            let message;
            try {
                message = JSON.parse(bytes.toString());
            } catch {
                return;
            }
            if (!message || typeof message.to !== 'string' || typeof message.type !== 'string' ||
                typeof message.payload !== 'string' || !Number.isInteger(message.port) ||
                message.port < 0 || message.port > 0xFFFF) return;

            const {port, type, payload} = message;
            const sourcePort = Number.isInteger(message.sourcePort) ? message.sourcePort & 0xFFFF : undefined;
            const packet = JSON.stringify({from: address, port, sourcePort, type, payload});
            if (message.to === broadcast) {
                for (const {socket: peer} of peers.values()) {
                    if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(packet);
                }
            } else {
                const peer = peers.get(message.to)?.socket;
                if (peer?.readyState === WebSocket.OPEN) peer.send(packet);
            }
        });

        socket.on('close', () => {
            peers.delete(address);
            if (peers.size) announcePeers(room);
            else rooms.delete(key);
        });
    });
    return relay;
}

module.exports = {connectToServer};
