import {mac2string, NumberDictionary, Signal1, string2mac} from "../../global/utils";
import {Stream} from "../../global/stream";
import type {KernelClock} from "./kernelclock";
import type {sceNetInet} from "../module/sceNetInet";
import {InetLan} from './inet_lan';
import type {InetLanLease} from './inet_lan';

export interface NetPacket {
	port: number;
	sourcePort?: number;
	type: string;
	mac: Uint8Array;
	payload: Uint8Array;
}

export interface AdhocNetwork {
	group: string;
	channel: number;
	bssid: Uint8Array;
	mode?: number;
	gameSharing?: {title: string; player: string};
}

export interface GameSharingRoom {
	product: string;
	network: AdhocNetwork;
}

export interface AdhocPeer {
	mac: Uint8Array;
	nickname: string;
}

export interface AdhocTransport {
	scan(receive: (networks: AdhocNetwork[]) => void): () => void;
	watch(group: string, available: (host: boolean) => void): () => void;
	join(network: AdhocNetwork, create: boolean, byName: boolean): void;
	send(packet: NetPacket, destination: Uint8Array): void;
	close(): void;
}

export interface AdhocEndpoint extends AdhocPeer {
	product: string;
	network(value: AdhocNetwork): void;
	peers(value: AdhocPeer[]): void;
	packet(value: NetPacket): void;
}

export type AdhocFactory = (endpoint: AdhocEndpoint) => AdhocTransport;

// Browser resources must never become part of a save-state graph.
const transports = new WeakMap<NetManager, AdhocTransport>();
const packetDropChecks = new WeakMap<NetManager, () => boolean>();
const infrastructureListeners = new WeakMap<NetManager, Signal1<InetLan | undefined>>();

export class NetManager {
	static adhocFactory?: AdhocFactory;
	static gameSharingFactory?: AdhocFactory;
	gameSharingRoom?: GameSharingRoom;
	private creating = false;

	private transport() {
		if (!this.wlanAvailable || !NetManager.adhocFactory) return;
		let transport = transports.get(this);
		if (!transport) {
			transport = NetManager.adhocFactory({
				product: this.discoveryProduct, mac: this.mac, nickname: this.adhocNickname,
				network: value => this.adhocNetwork = value,
				peers: value => this.setPeers(value),
				packet: value => this.receiveAdhocPacket(value),
			});
			transports.set(this, transport);
		}
		return transport;
	}

	inet?: sceNetInet;
	wlanSwitchOverride = -1;
	wlanPower = true;
	get wlanSwitch() { return this.wlanSwitchOverride >= 0 ? this.wlanSwitchOverride : 1; }
	get wlanAvailable() { return !!this.wlanSwitch && this.wlanPower !== false; }
	infrastructureActive = false;
	lan?: InetLan;
	adhocGroup?: string;
	adhocNetwork?: AdhocNetwork;
	private linkEpoch?: number;
	get adhocLinkEpoch() { return this.linkEpoch ?? 0; }
	adhocPeers: AdhocPeer[] = [];
	readonly onPacket = new Signal1<NetPacket>();
	readonly onAdhocPeersChanged = new Signal1<AdhocPeer[]>();
	private adhocProduct = '';
	adhocNickname = '';
	private adhocChannel = 1;
	private joinByName = false;
	private relayPaused = false;
	private ws: WebSocket|null = null;
	private readonly scanSockets = new Set<WebSocket>();
	private cancelAdhocScan?: () => void;
	private reconnectTimer?: number;
	private cancelDiscovery?: () => void;
	private cancelDiscoveryWatch?: () => void;
	private _onmessageSignals = <NumberDictionary<Signal1<NetPacket>>>{};
	private readonly initialMac = randomLocalMac();
	mac = this.initialMac;

	get hasActiveRelay() {
		return transports.has(this) || !!this.ws || !!this.lan || this.reconnectTimer !== undefined || this.scanSockets.size > 0 ||
			this.cancelAdhocScan !== undefined || this.cancelDiscovery !== undefined || this.cancelDiscoveryWatch !== undefined;
	}

	setPacketDropCheck(check: () => boolean) { packetDropChecks.set(this, check); }

	private shouldDropPacket() { return packetDropChecks.get(this)?.() ?? false; }

	private receiveAdhocPacket(packet: NetPacket) {
		if (this.shouldDropPacket()) return;
		this._onmessageSignals[packet.port]?.dispatch(packet);
		this.onPacket.dispatch(packet);
	}

	onInfrastructureChanged(callback: (lan?: InetLan) => void) {
		let listeners = infrastructureListeners.get(this);
		if (!listeners) infrastructureListeners.set(this, listeners = new Signal1());
		return listeners.add(callback);
	}

	joinInfrastructure(bssid: Uint8Array, onLease: (lease?: InetLanLease) => void, requested?: InetLanLease) {
		this.lan?.close();
		const params = new URLSearchParams({lan: mac2string(bssid)});
		if (requested) {
			params.set('ip', String(requested.ip));
			params.set('mask', String(requested.mask));
			params.set('gateway', String(requested.gateway));
		}
		const socket = this.openRelay(params);
		if (!socket) {
			if (requested) {
				this.leaveInfrastructure();
				onLease();
			}
			return;
		}
		this.lan = new InetLan(socket, lease => {
			// A relay without static address support may still offer an automatic lease.
			if (!lease || requested && (lease.ip !== requested.ip || lease.mask !== requested.mask || lease.gateway !== requested.gateway)) {
				this.leaveInfrastructure();
				onLease();
			} else {
				onLease(lease);
				infrastructureListeners.get(this)?.dispatch(this.lan);
			}
		}, () => this.shouldDropPacket());
		this.inet?.attachLan(this.lan);
	}

	leaveInfrastructure() {
		const lan = this.lan;
		if (lan) {
			this.inet?.disconnectLan(lan);
			lan.close();
		}
		this.lan = undefined;
		this.infrastructureActive = false;
		if (lan) infrastructureListeners.get(this)?.dispatch(undefined);
	}

	isLocalMac(address: Uint8Array) {
		return address.length === 6 && [this.mac, this.initialMac].some(mac => address.every((byte, index) => byte === mac[index]));
	}

	waitForAdhocDiscovery(clock: KernelClock, delay: number) {
		// The local connect callback precedes the first beacon. Join the relay
		// at the beacon so both consoles see the peer before exchanging data.
		this.cancelDiscovery?.();
		this.cancelDiscovery = clock.schedule(delay, () => {
			this.cancelDiscovery = undefined;
			this.connectOnce();
		});
	}

	configureAdhoc(product: Uint8Array, nickname: string, channel: number) {
		this.adhocProduct = Array.from(product, byte => byte.toString(16).padStart(2, '0')).join('');
		this.adhocNickname = nickname;
		this.adhocChannel = channel || 1;
	}

	private get discoveryProduct() {
		const room = this.gameSharingRoom;
		if (room && (this.adhocGroup === undefined || (this.creating ? this.adhocGroup === room.network.group :
			this.adhocNetwork && sameAdhocNetwork(this.adhocNetwork, room.network)))) return room.product;
		return this.adhocProduct;
	}

	getGameSharingRoom(): GameSharingRoom | undefined {
		const network = this.adhocNetwork;
		if (this.adhocGroup && this.discoveryProduct && network && !network.mode) {
			return {product: this.discoveryProduct, network: {...network, bssid: network.bssid.slice()}};
		}
	}

	scanAdhocNetworks(receive: (networks: AdhocNetwork[]) => void) {
		this.cancelAdhocScan?.();
		if (!this.wlanAvailable) return;
		const room = this.gameSharingRoom;
		const product = this.discoveryProduct;
		let primaryRooms: AdhocNetwork[] = [], gameRooms: AdhocNetwork[] = [];
		const report = () => receive([...primaryRooms, ...gameRooms.filter(game =>
			!primaryRooms.some(primary => sameAdhocNetwork(primary, game)))]);
		const primary = this.scanAdhocProduct(product, false, networks => {
			primaryRooms = room && product === room.product ? networks.filter(network =>
				sameAdhocNetwork(network, room.network) || (product === this.adhocProduct && network.group !== room.network.group)) : networks;
			report();
		});
		// The downloaded program may scan for a new lobby under its own product ID.
		const gameplay = room && this.adhocProduct && product !== this.adhocProduct ?
			this.scanAdhocProduct(this.adhocProduct, true, networks => { gameRooms = networks; report(); }) : undefined;
		if (!primary && !gameplay) return;
		const cancel = () => {
			if (this.cancelAdhocScan !== cancel) return;
			this.cancelAdhocScan = undefined;
			primary?.();
			gameplay?.();
		};
		return this.cancelAdhocScan = cancel;
	}

	private scanAdhocProduct(product: string, auxiliary: boolean, receive: (networks: AdhocNetwork[]) => void) {
		const transport = auxiliary ? NetManager.adhocFactory?.({product, mac: this.mac, nickname: this.adhocNickname,
			network() {}, peers() {}, packet() {}}) : this.transport();
		if (transport) {
			const cancel = transport.scan(receive);
			return () => {
				cancel();
				if (auxiliary) transport.close();
				else if (!this.cancelDiscoveryWatch && this.adhocGroup === undefined && transports.get(this) === transport) this.closeTransport();
			};
		}
		const socket = this.openRelay(new URLSearchParams({scan: '1', product}));
		if (!socket) return;
		this.scanSockets.add(socket);
		socket.onclose = () => this.scanSockets.delete(socket);
		socket.onmessage = ({data}) => {
			const message = JSON.parse(data);
			if (message.from !== 'ff:ff:ff:ff:ff:ff' || message.type !== 'scan' || !Array.isArray(message.payload)) return;
			const networks: unknown[] = message.payload;
			receive(networks.map(readAdhocNetwork).filter(network => network !== undefined));
		};
		return () => {
			this.scanSockets.delete(socket);
			socket.onmessage = null;
			socket.close();
		};
	}

	watchAdhocDiscovery(group: string, available: (host: boolean) => void) {
		this.cancelDiscoveryWatch?.();
		const transport = this.transport();
		if (transport) {
			const stop = transport.watch(group, available);
			const cancel = () => {
				if (this.cancelDiscoveryWatch !== cancel) return;
				this.cancelDiscoveryWatch = undefined;
				stop();
				if (this.adhocGroup === undefined) this.closeTransport();
			};
			return this.cancelDiscoveryWatch = cancel;
		}
		const socket = this.openRelay(new URLSearchParams({discover: group, product: this.discoveryProduct}));
		if (!socket) return;
		socket.onmessage = ({data}) => {
			const message = JSON.parse(data);
			if (message.from === 'ff:ff:ff:ff:ff:ff' && message.type === 'discovery' && typeof message.payload === 'boolean') {
				available(message.payload);
			}
		};
		const clear = () => {
			if (this.cancelDiscoveryWatch === cancel) this.cancelDiscoveryWatch = undefined;
		};
		const cancel = () => {
			socket.onmessage = null;
			socket.close();
			clear();
		};
		socket.onclose = clear;
		return this.cancelDiscoveryWatch = cancel;
	}

	onmessage(port: number) {
		if (!this._onmessageSignals[port]) this._onmessageSignals[port] = new Signal1<NetPacket>();
		return this._onmessageSignals[port];
	}

	joinAdhocGroup(group: string, network: AdhocNetwork | undefined, joinByName: boolean) {
		const previousProduct = this.discoveryProduct;
		this.linkEpoch = this.adhocLinkEpoch + 1;
		const room = this.gameSharingRoom?.network;
		if (joinByName && !network && group === room?.group) {
			network = room;
			joinByName = false;
		}
		this.creating = !network;
		this.adhocGroup = group;
		this.adhocNetwork = network ?? {group, channel: this.adhocChannel, bssid: randomLocalMac()};
		if (this.discoveryProduct !== previousProduct) this.closeTransport();
		this.joinByName = joinByName;
		this.relayPaused = false;
		this.connectOnce();
	}

	connectOnce() {
		if (!this.wlanAvailable || this.adhocGroup === undefined || this.cancelDiscovery || this.relayPaused || this.ws || this.reconnectTimer !== undefined) return;
		const transport = this.transport();
		if (transport && this.adhocNetwork) return transport.join(this.adhocNetwork, this.creating, this.joinByName);
		const params = new URLSearchParams({
			group: this.adhocGroup, mac: mac2string(this.mac), product: this.discoveryProduct,
			nickname: this.adhocNickname, channel: String(this.adhocNetwork?.channel ?? this.adhocChannel),
		});
		if (this.adhocNetwork) params.set('bssid', mac2string(this.adhocNetwork.bssid));
		if (this.adhocNetwork?.mode === 1) params.set('mode', '1');
		if (this.joinByName) params.set('joinByName', '1');
		const socket = this.openRelay(params);
		if (!socket) return;
		this.ws = socket;

		socket.onclose = () => {
			this.ws = null;
			this.setPeers([]);
			this.reconnectTimer = window.setTimeout(() => {
				this.reconnectTimer = undefined;
				this.connectOnce();
			}, 5000);
		};
		socket.onmessage = (e) => {
            const info = JSON.parse(e.data);
            if (info.from == 'ff:ff:ff:ff:ff:ff') {
				console.info('NetManager: from_server:', info);
				switch (info.type) {
					case 'setid':
						if (validMac(info.payload)) this.mac = string2mac(info.payload);
						break;
					case 'network':
						const network = readAdhocNetwork(info.payload);
						if (network) {
							this.adhocNetwork = network;
							this.joinByName = false;
						}
						break;
					case 'peers':
						if (!Array.isArray(info.payload)) break;
						const peers: unknown[] = info.payload;
						this.setPeers(peers.map(readAdhocPeer).filter(peer => peer !== undefined));
						break;
				}
            } else if (validMac(info.from)) {
				const mac = string2mac(info.from);
				if (!this.adhocPeers.some(peer => peer.mac.every((byte, index) => byte === mac[index]))) return;
                const packet = {
                    port: info.port,
                    sourcePort: Number.isInteger(info.sourcePort) ? info.sourcePort & 0xFFFF : undefined,
                    type: info.type,
                    mac,
                    payload: Stream.fromBase64(info.payload).toUInt8Array(),
                };
                //console.info('NetManager: from_user:', { port: info.port, type: info.type, mac: info.from, payload: Stream.fromBase64(info.payload).toStringAll() });
				this.receiveAdhocPacket(packet);
			}
		};
	}

	private openRelay(params: URLSearchParams) {
		if (!this.wlanAvailable || typeof location === 'undefined' || !location.host || typeof WebSocket === 'undefined') return;
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		return new WebSocket(`${protocol}//${location.host}/adhoc?${params}`, 'adhoc');
	}

	leaveAdhocGroup() {
		this.adhocGroup = undefined;
		this.adhocNetwork = undefined;
		this.cancelDiscovery?.();
		this.cancelDiscovery = undefined;
		this.cancelDiscoveryWatch?.();
		this.setPeers([]);
		this.pauseAdhocTransport();
	}

	private closeTransport() {
		const transport = transports.get(this);
		transports.delete(this);
		transport?.close();
	}

	pauseAdhocTransport() {
		this.linkEpoch = this.adhocLinkEpoch + 1;
		this.relayPaused = true;
		this.cancelAdhocScan?.();
		this.closeTransport();
		if (this.reconnectTimer !== undefined) window.clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		const ws = this.ws;
		if (!ws) return;
		this.ws = null;
		ws.onclose = null;
		ws.onmessage = null;
		ws.close();
	}

	private setPeers(peers: AdhocPeer[]) {
		this.adhocPeers = peers;
		this.onAdhocPeersChanged.dispatch(peers);
	}

	send(port: number, type: string, toMac: Uint8Array, data: Uint8Array, sourcePort?: number) {
		if (!this.wlanAvailable) return;
		this.connectOnce();
		const transport = transports.get(this);
		if (transport && !this.relayPaused && !this.cancelDiscovery && this.adhocGroup !== undefined) {
			if (this.shouldDropPacket()) return;
			return transport.send({port, type, mac: this.mac, payload: data, sourcePort}, toMac);
		}
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		if (this.shouldDropPacket()) return;
		//console.info('NetManager: send:', { type: type, port: port, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toStringAll() });
		this.ws.send(JSON.stringify({ type, port, sourcePort, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toBase64() }));
	}
}

function sameAdhocNetwork(a: AdhocNetwork, b: AdhocNetwork) {
	return a.group === b.group && a.channel === b.channel && (a.mode ?? 0) === (b.mode ?? 0) &&
		a.bssid.length === b.bssid.length && a.bssid.every((byte, index) => byte === b.bssid[index]);
}

function randomLocalMac() {
	return Uint8Array.of(0x02, ...Array.from({length: 5}, () => Math.floor(Math.random() * 256)));
}

function validMac(value: unknown): value is string {
	return typeof value === 'string' && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value);
}

export function readAdhocNetwork(value: unknown): AdhocNetwork | undefined {
	if (!value || typeof value !== 'object') return;
	const {group, channel, bssid, mode, gameSharing} = value as {group?: unknown; channel?: unknown; bssid?: unknown; mode?: unknown; gameSharing?: unknown};
	if (typeof group !== 'string' || !/^[a-zA-Z0-9]{0,8}$/.test(group) ||
		typeof channel !== 'number' || ![1, 6, 11].includes(channel) || !validMac(bssid)) return;
	const network: AdhocNetwork = {group, channel, bssid: string2mac(bssid), mode: mode === 1 ? 1 : 0};
	if (gameSharing && typeof gameSharing === 'object') {
		const {title, player} = gameSharing as {title?: unknown; player?: unknown};
		if (typeof title === 'string' && typeof player === 'string' && title.length <= 64 && player.length <= 32 &&
			!/[\p{Cc}\p{Cf}]/u.test(title + player) && title.trim() && player.trim()) {
			network.gameSharing = {title, player};
		}
	}
	return network;
}

function readAdhocPeer(value: unknown): AdhocPeer | undefined {
	if (!value || typeof value !== 'object') return;
	const {address, nickname} = value as {address?: unknown; nickname?: unknown};
	if (!validMac(address) || typeof nickname !== 'string') return;
	return {mac: string2mac(address), nickname};
}
