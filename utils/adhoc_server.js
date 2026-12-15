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

function connectToServer(server) {
    const relay = new WebSocketServer({
        server,
        path: '/adhoc',
        maxPayload: 1024 * 1024,
        verifyClient: allowedOrigin,
        handleProtocols: protocols => protocols.has('adhoc') ? 'adhoc' : false,
    });
    const groups = new Map();

    relay.on('connection', (socket, request) => {
        const url = new URL(request.url, 'http://localhost');
        const group = url.searchParams.get('group') ?? '';
        const wanted = url.searchParams.get('mac');
        const peers = groups.get(group) ?? new Map();
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group) ||
            (wanted !== null && (!macPattern.test(wanted) || (parseInt(wanted.slice(0, 2), 16) & 3) !== 2 || peers.has(wanted)))) {
            socket.close(1008, 'Invalid group or address');
            return;
        }

        let address = wanted ?? randomMac();
        while (peers.has(address)) address = randomMac();
        groups.set(group, peers);
        peers.set(address, socket);
        socket.send(JSON.stringify({from: serverMac, port: 0, type: 'setid', payload: address}));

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
                for (const peer of peers.values()) {
                    if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(packet);
                }
            } else {
                const peer = peers.get(message.to);
                if (peer?.readyState === WebSocket.OPEN) peer.send(packet);
            }
        });

        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
            peers.delete(address);
            if (!peers.size) groups.delete(group);
        });
    });
    return relay;
}

module.exports = {connectToServer};
