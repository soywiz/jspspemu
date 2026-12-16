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
}

export interface AdhocPeer {
	mac: Uint8Array;
	nickname: string;
}

export class NetManager {
	inet?: sceNetInet;
	infrastructureActive = false;
	lan?: InetLan;
	adhocGroup?: string;
	adhocNetwork?: AdhocNetwork;
	adhocPeers: AdhocPeer[] = [];
	readonly onPacket = new Signal1<NetPacket>();
	readonly onAdhocPeersChanged = new Signal1<AdhocPeer[]>();
	private adhocProduct = '';
	private adhocNickname = '';
	private adhocChannel = 1;
	private joinByName = false;
	private relayPaused = false;
	private ws: WebSocket|null = null;
	private readonly scanSockets = new Set<WebSocket>();
	private reconnectTimer?: number;
	private cancelDiscovery?: () => void;
	private cancelDiscoveryWatch?: () => void;
	private pendingPeers?: AdhocPeer[];
	private discoveredPeers?: AdhocPeer[];
	private _onmessageSignals = <NumberDictionary<Signal1<NetPacket>>>{};
	private readonly initialMac = randomLocalMac();
	mac = this.initialMac;

	get hasActiveRelay() {
		return !!this.ws || !!this.lan || this.reconnectTimer !== undefined || this.scanSockets.size > 0 || this.cancelDiscoveryWatch !== undefined;
	}

	joinInfrastructure(bssid: Uint8Array, onLease: (lease?: InetLanLease) => void) {
		this.lan?.close();
		const socket = this.openRelay(new URLSearchParams({lan: mac2string(bssid)}));
		if (!socket) return;
		this.lan = new InetLan(socket, lease => {
			if (!lease) this.leaveInfrastructure();
			onLease(lease);
		});
		this.inet?.attachLan(this.lan);
	}

	leaveInfrastructure() {
		if (this.lan) {
			this.inet?.disconnectLan(this.lan);
			this.lan.close();
		}
		this.lan = undefined;
		this.infrastructureActive = false;
	}

	isLocalMac(address: Uint8Array) {
		return address.length === 6 && [this.mac, this.initialMac].some(mac => address.every((byte, index) => byte === mac[index]));
	}

	waitForAdhocDiscovery(clock: KernelClock, delay: number) {
		// The connect callback can reach the game before the first peer beacons are visible.
		this.cancelDiscovery?.();
		const publish = () => {
			this.cancelDiscovery = undefined;
			const peers = this.pendingPeers;
			this.pendingPeers = undefined;
			this.discoveredPeers = undefined;
			if (peers) this.setPeers(peers);
		};
		this.cancelDiscovery = clock.schedule(delay, () => {
			if (this.discoveredPeers && this.pendingPeers?.length === 0) {
				// Publish a beacon received during the join before applying a subsequent departure.
				this.cancelDiscovery = clock.schedule(10000, publish);
				this.adhocPeers = this.discoveredPeers;
				this.onAdhocPeersChanged.dispatch(this.adhocPeers);
			} else {
				publish();
			}
		});
	}

	configureAdhoc(product: Uint8Array, nickname: string, channel: number) {
		this.adhocProduct = Array.from(product, byte => byte.toString(16).padStart(2, '0')).join('');
		this.adhocNickname = nickname;
		this.adhocChannel = channel || 1;
	}

	scanAdhocNetworks(receive: (networks: AdhocNetwork[]) => void) {
		const socket = this.openRelay(new URLSearchParams({scan: '1', product: this.adhocProduct}));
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
		const socket = this.openRelay(new URLSearchParams({discover: group, product: this.adhocProduct}));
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
		this.adhocGroup = group;
		this.adhocNetwork = network ?? {group, channel: this.adhocChannel, bssid: randomLocalMac()};
		this.joinByName = joinByName;
		this.relayPaused = false;
		this.connectOnce();
	}

	connectOnce() {
		if (this.adhocGroup === undefined || this.relayPaused || this.ws || this.reconnectTimer !== undefined) return;
		const params = new URLSearchParams({
			group: this.adhocGroup, mac: mac2string(this.mac), product: this.adhocProduct,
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
				this._onmessageSignals[packet.port]?.dispatch(packet);
				this.onPacket.dispatch(packet);
			}
		};
	}

	private openRelay(params: URLSearchParams) {
		if (typeof location === 'undefined' || !location.host || typeof WebSocket === 'undefined') return;
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		return new WebSocket(`${protocol}//${location.host}/adhoc?${params}`, 'adhoc');
	}

	leaveAdhocGroup() {
		this.adhocGroup = undefined;
		this.adhocNetwork = undefined;
		this.cancelDiscovery?.();
		this.cancelDiscovery = undefined;
		this.cancelDiscoveryWatch?.();
		this.pendingPeers = undefined;
		this.discoveredPeers = undefined;
		this.setPeers([]);
		this.pauseAdhocTransport();
	}

	pauseAdhocTransport() {
		this.relayPaused = true;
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
		if (this.cancelDiscovery) {
			this.pendingPeers = peers;
			if (peers.length) this.discoveredPeers ??= peers;
			return;
		}
		this.adhocPeers = peers;
		this.onAdhocPeersChanged.dispatch(peers);
	}

	send(port: number, type: string, toMac: Uint8Array, data: Uint8Array, sourcePort?: number) {
		this.connectOnce();
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		//console.info('NetManager: send:', { type: type, port: port, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toStringAll() });
		this.ws.send(JSON.stringify({ type, port, sourcePort, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toBase64() }));
	}
}

function randomLocalMac() {
	return Uint8Array.of(0x02, ...Array.from({length: 5}, () => Math.floor(Math.random() * 256)));
}

function validMac(value: unknown): value is string {
	return typeof value === 'string' && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value);
}

function readAdhocNetwork(value: unknown): AdhocNetwork | undefined {
	if (!value || typeof value !== 'object') return;
	const {group, channel, bssid, mode} = value as {group?: unknown; channel?: unknown; bssid?: unknown; mode?: unknown};
	if (typeof group !== 'string' || !/^[a-zA-Z0-9]{0,8}$/.test(group) ||
		typeof channel !== 'number' || ![1, 6, 11].includes(channel) || !validMac(bssid)) return;
	return {group, channel, bssid: string2mac(bssid), mode: mode === 1 ? 1 : 0};
}

function readAdhocPeer(value: unknown): AdhocPeer | undefined {
	if (!value || typeof value !== 'object') return;
	const {address, nickname} = value as {address?: unknown; nickname?: unknown};
	if (!validMac(address) || typeof nickname !== 'string') return;
	return {mac: string2mac(address), nickname};
}
