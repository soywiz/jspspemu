const {randomBytes} = require('node:crypto');
const dns = require('node:dns').promises;
const {WebSocket, WebSocketServer} = require('ws');

const broadcast = '00:00:00:00:00:00';
const serverMac = 'ff:ff:ff:ff:ff:ff';
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const lanSubnet = 0xc0a84d00;
const lanPrefixLength = 24;
const lanMask = 0xffffff00;
const lanGateway = lanSubnet + 1;
const lanBroadcast = 0xffffffff;
const ssdpMulticast = 0xeffffffa;
const ssdpPort = 1900;

async function resolveLanName(name, reverse) {
    const records = reverse ? await dns.reverse(name) : await dns.resolve4(name);
    return records[0] ?? null;
}

function registerLanPeer(rooms, socket, bssid, params, resolveName) {
    if (!macPattern.test(bssid)) return socket.close(1008, 'Invalid access point');
    const peers = rooms.get(bssid) ?? new Map();
    const requested = params.get('ip');
    let ip = lanSubnet + 2;
    if (requested === null) {
        while (ip < lanSubnet + 255 && peers.has(ip)) ip++;
        if (ip === lanSubnet + 255) return socket.close(1013, 'No free addresses');
    } else {
        ip = Number(requested);
        if (!Number.isInteger(ip) || String(ip) !== requested || ip <= lanGateway || ip >= lanSubnet + 255 ||
            params.get('mask') !== String(lanMask) || params.get('gateway') !== String(lanGateway)) {
            return socket.close(1008, 'Static address outside the virtual subnet');
        }
        if (peers.has(ip)) return socket.close(1008, 'Static address already in use');
    }
    peers.set(ip, socket);
    rooms.set(bssid, peers);
    socket.send(JSON.stringify({type: 'lease', ip, prefixLength: lanPrefixLength, gateway: lanGateway}));

    const lookups = new Set();
    socket.on('message', (bytes, binary) => {
        if (binary) return;
        let message;
        try {
            message = JSON.parse(bytes.toString());
        } catch {
            return;
        }
        if (message?.type === 'dns') {
            const {id, name, reverse} = message;
            if (!Number.isInteger(id) || id <= 0 || typeof reverse !== 'boolean' || lookups.has(id) || lookups.size >= 16 ||
                typeof name !== 'string' || name.length > 253 || !/^[a-z0-9_][a-z0-9_.-]*$/i.test(name)) return;
            lookups.add(id);
            Promise.resolve().then(() => resolveName(name, reverse)).catch(() => null).then(result => {
                lookups.delete(id);
                if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'dns', id, result}));
            });
            return;
        }
        if (!message || message.type !== 'inet' || !['tcp', 'udp'].includes(message.protocol) ||
            ![message.port, message.sourcePort].every(port => Number.isInteger(port) && port > 0 && port <= 65535) ||
            typeof message.data !== 'string' || message.data.length > 88000 || message.data.length % 4 !== 0 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(message.data)) return;
        const broadcast = message.to === lanBroadcast || message.to === lanSubnet + 255 ||
            (message.to === ssdpMulticast && message.port === ssdpPort);
        const packet = JSON.stringify({type: 'inet', protocol: message.protocol, from: ip, port: message.port,
            sourcePort: message.sourcePort, data: message.data});
        if (broadcast && message.protocol === 'udp') {
            for (const peer of peers.values()) if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(packet);
        } else {
            const peer = peers.get(message.to);
            if (peer?.readyState === WebSocket.OPEN) peer.send(packet);
        }
    });

    socket.on('close', () => {
        peers.delete(ip);
        if (peers.size === 0) rooms.delete(bssid);
        else for (const peer of peers.values()) {
            if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify({type: 'departure', ip}));
        }
    });
}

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

function connectToServer(server, {resolveName = resolveLanName} = {}) {
    const relay = new WebSocketServer({
        server,
        path: '/adhoc',
        maxPayload: 1024 * 1024,
        verifyClient: allowedOrigin,
        handleProtocols: protocols => protocols.has('adhoc') ? 'adhoc' : false,
    });
    const rooms = new Map();
    const lanRooms = new Map();
    const discoveries = new Map();

    function announceDiscovery(product, group) {
        const watching = discoveries.get(`${product}:${group}`);
        if (!watching?.size) return;
        const existing = [...rooms.values()].some(room => room.product === product && room.network.group === group && !room.network.mode);
        if (!existing && watching.size < 2) return;
        let host = !existing;
        for (const socket of watching) {
            if (socket.readyState !== WebSocket.OPEN) continue;
            socket.send(JSON.stringify({from: serverMac, type: 'discovery', payload: host}));
            host = false;
        }
    }

    relay.on('connection', (socket, request) => {
        socket.on('error', () => socket.terminate());
        const url = new URL(request.url, 'http://localhost');
        const accessPoint = url.searchParams.get('lan');
        if (accessPoint !== null) return registerLanPeer(lanRooms, socket, accessPoint, url.searchParams, resolveName);
        const product = url.searchParams.get('product') ?? '';
        if (!/^[0-9a-f]{0,32}$/.test(product)) {
            socket.close(1008, 'Invalid product');
            return;
        }
        if (url.searchParams.get('scan') === '1') {
            const networks = [...rooms.values()].filter(({product: roomProduct, network, peers}) =>
                roomProduct === product && network.group && (!network.mode || peers.has(network.bssid))).map(room => room.network);
            socket.send(JSON.stringify({from: serverMac, type: 'scan', payload: networks}));
            socket.close();
            return;
        }

        const discovery = url.searchParams.get('discover');
        if (discovery !== null) {
            if (!/^[a-zA-Z0-9]{1,8}$/.test(discovery)) {
                socket.close(1008, 'Invalid discovery group');
                return;
            }
            const key = `${product}:${discovery}`;
            const watching = discoveries.get(key) ?? new Set();
            watching.add(socket);
            discoveries.set(key, watching);
            socket.on('close', () => {
                watching.delete(socket);
                if (watching.size) announceDiscovery(product, discovery);
                else discoveries.delete(key);
            });
            announceDiscovery(product, discovery);
            return;
        }

        const group = url.searchParams.get('group') ?? '';
        const requestedBssid = url.searchParams.get('bssid');
        const wanted = url.searchParams.get('mac');
        const mode = url.searchParams.get('mode') === '1' ? 1 : 0;
        if (!/^[a-zA-Z0-9]{0,8}$/.test(group) ||
            (mode && requestedBssid === null) ||
            (requestedBssid !== null && !macPattern.test(requestedBssid)) ||
            (wanted !== null && (!macPattern.test(wanted) || (parseInt(wanted.slice(0, 2), 16) & 3) !== 2))) {
            socket.close(1008, 'Invalid group or address');
            return;
        }
        const prefix = `${product}:${group}:${mode}:`;
        const byName = requestedBssid === null || url.searchParams.get('joinByName') === '1';
        let existing = rooms.get(prefix + requestedBssid);
        if (!existing && byName) {
            existing = [...rooms.values()].find(room => room.product === product && room.network.group === group && room.network.mode === mode);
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
                mode,
            },
        };
        const nickname = (url.searchParams.get('nickname') ?? '').slice(0, 127);
        const peers = room.peers;
        rooms.set(key, room);
        peers.set(address, {socket, address, nickname});
        socket.send(JSON.stringify({from: serverMac, port: 0, type: 'setid', payload: address}));
        socket.send(JSON.stringify({from: serverMac, type: 'network', payload: room.network}));
        announcePeers(room);
        announceDiscovery(product, group);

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
            announceDiscovery(product, group);
        });
    });
    return relay;
}

module.exports = {connectToServer};
