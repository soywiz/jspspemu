import {mac2string, NumberDictionary, Signal1, string2mac} from "../../global/utils";
import {Stream} from "../../global/stream";

export interface NetPacket {
	port: number;
	sourcePort?: number;
	type: string;
	mac: Uint8Array;
	payload: Uint8Array;
}

export class NetManager {
	adhocGroup?: string;
	private ws: WebSocket|null = null;
	private reconnectTimer?: number;
	private _onmessageSignals = <NumberDictionary<Signal1<NetPacket>>>{};
	private readonly initialMac = Uint8Array.of(0x02, ...Array.from({length: 5}, () => Math.floor(Math.random() * 256)));
	mac = this.initialMac;

	isLocalMac(address: Uint8Array) {
		return address.length === 6 && [this.mac, this.initialMac].some(mac => address.every((byte, index) => byte === mac[index]));
	}

	onmessage(port: number) {
		if (!this._onmessageSignals[port]) this._onmessageSignals[port] = new Signal1<NetPacket>();
		return this._onmessageSignals[port];
	}

	connectOnce() {
		if (this.adhocGroup === undefined || this.ws || this.reconnectTimer !== undefined ||
			typeof location === 'undefined' || !location.host || typeof WebSocket === 'undefined') return;
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		const params = new URLSearchParams({group: this.adhocGroup, mac: mac2string(this.mac)});
		this.ws = new WebSocket(`${protocol}//${location.host}/adhoc?${params}`, 'adhoc');

		this.ws.onclose = () => {
			this.ws = null;
			this.reconnectTimer = window.setTimeout(() => {
				this.reconnectTimer = undefined;
				this.connectOnce();
			}, 5000);
		};
		this.ws.onmessage = (e) => {
            const info = JSON.parse(e.data);
            if (info.from == 'ff:ff:ff:ff:ff:ff') {
				console.info('NetManager: from_server:', info);
				switch (info.type) {
					case 'setid':
						if (validMac(info.payload)) this.mac = string2mac(info.payload);
						break;
				}
            } else if (validMac(info.from)) {
                const packet = {
                    port: info.port,
                    sourcePort: Number.isInteger(info.sourcePort) ? info.sourcePort & 0xFFFF : undefined,
                    type: info.type,
                    mac: string2mac(info.from),
                    payload: Stream.fromBase64(info.payload).toUInt8Array(),
                };
                //console.info('NetManager: from_user:', { port: info.port, type: info.type, mac: info.from, payload: Stream.fromBase64(info.payload).toStringAll() });
				this.onmessage(info.port).dispatch(packet);
			}
		};
	}

	leaveAdhocGroup() {
		this.adhocGroup = undefined;
		if (this.reconnectTimer !== undefined) window.clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		const ws = this.ws;
		if (!ws) return;
		this.ws = null;
		ws.onclose = null;
		ws.onmessage = null;
		ws.close();
	}

	send(port: number, type: string, toMac: Uint8Array, data: Uint8Array, sourcePort?: number) {
		this.connectOnce();
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		//console.info('NetManager: send:', { type: type, port: port, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toStringAll() });
		this.ws.send(JSON.stringify({ type, port, sourcePort, to: mac2string(toMac), payload: Stream.fromUint8Array(data).toBase64() }));
	}
}

function validMac(value: unknown): value is string {
	return typeof value === 'string' && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value);
}
