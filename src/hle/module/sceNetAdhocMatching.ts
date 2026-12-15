import {Cancelable, mac2string} from "../../global/utils";
import {Stream} from "../../global/stream";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, U32} from "../utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";

const MATCHING_LIMIT = 15;

export class sceNetAdhocMatching {
	constructor(private context: EmulatorContext) {
	}

	private poolSize?: number;
	private readonly matchings = new Map<number, Matching>();
	private nextId = 1;
	private nextPort = 0x1000;

	/** Initialise the Adhoc matching library */
	@nativeFunction(0x2A2A1E07, 150)
	@I32 sceNetAdhocMatchingInit(@I32 memSize: number) {
		if (this.poolSize !== undefined) return Errors.ERROR_NET_MATCHING_ALREADY_INITIALIZED;
		if (memSize < 0x20) return Errors.ERROR_NET_MATCHING_NO_SPACE;
		this.poolSize = memSize - 0x20;
		return 0;
	}

	/** Terminate the Adhoc matching library */
	@nativeFunction(0x7945ECDA, 150)
    @I32 sceNetAdhocMatchingTerm() {
		for (const matching of this.matchings.values()) matching.stop();
		this.matchings.clear();
		this.poolSize = undefined;
		this.nextId = 1;
		this.nextPort = 0x1000;
		return 0;
	}

	@nativeFunction(0x40F8F435, 150)
	@I32 sceNetAdhocMatchingGetPoolMaxAlloc() {
		if (this.poolSize === undefined) return Errors.ERROR_NET_MATCHING_NOT_INITIALIZED;
		return 0;
	}

	@nativeFunction(0x9C5CFB7D, 150)
	@I32 sceNetAdhocMatchingGetPoolStat(@PTR output: Stream | null) {
		if (this.poolSize === undefined) return Errors.ERROR_NET_MATCHING_NOT_INITIALIZED;
		if (!output || output.available < 12) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		output.writeInt32(this.poolSize);
		output.writeInt32(0);
		output.writeInt32(this.poolSize);
		return 0;
	}

	/** Create an Adhoc matching object */
	@nativeFunction(0xCA5EDA6F, 150)
    @I32 sceNetAdhocMatchingCreate(
        @I32 mode: Mode,
        @I32 maxPeers: number, @I32 port: number, @I32 bufSize: number,
        @I32 helloDelay: number, @I32 pingDelay: number, @I32 initCount: number,
        @I32 msgDelay: number, @U32 callback: number
    ) {
		if (this.poolSize === undefined) return Errors.ERROR_NET_MATCHING_NOT_INITIALIZED;
		if (mode < 1 || mode > 3) return Errors.ERROR_NET_MATCHING_INVALID_MODE;
		if (maxPeers < 2 || maxPeers > 16) return Errors.ERROR_NET_MATCHING_INVALID_MAX_PEERS;
		if (bufSize < 4 + maxPeers * 6) return Errors.ERROR_NET_MATCHING_RECEIVE_BUFFER_TOO_SHORT;
		if ((mode !== Mode.Client && (helloDelay <= 0 || pingDelay <= 0)) || initCount < 0 || msgDelay <= 0) {
			return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		}
		if (this.matchings.size >= MATCHING_LIMIT) return Errors.ERROR_NET_MATCHING_NO_IDS;
		port &= 0xFFFF;
		if (!port) {
			do {
				port = this.nextPort;
				this.nextPort = port === 0x7FFF ? 0x1000 : port + 1;
			} while (this.portInUse(port));
		}
		if (this.portInUse(port)) return Errors.ERROR_NET_MATCHING_PORT_IN_USE;
		let id: number;
		do {
			id = this.nextId;
			this.nextId = id === MATCHING_LIMIT ? 1 : id + 1;
		} while (this.matchings.has(id));
		const matching = new Matching(this.context, mode, maxPeers, port, bufSize, helloDelay, pingDelay, initCount, msgDelay, callback);
		matching.id = id;
		this.matchings.set(id, matching);
		return matching.id;
	}

	private portInUse(port: number) {
		for (const matching of this.matchings.values()) if (matching.port === port) return true;
		return false;
	}

	/** Select a matching target */
	@nativeFunction(0x5E3D4B79, 150)
    @I32 sceNetAdhocMatchingSelectTarget(
        @I32 matchingId: number, @PTR macStream:Stream,
        @I32 dataLength: number, @PTR dataPointer: Stream
    ) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
        const mac = macStream.readBytes(6);
        matching.selectTarget(mac, (dataPointer && dataLength) ? dataPointer.readBytes(dataLength) : null);
		return 0;
	}

	@nativeFunction(0xEA3C6108, 150)
    @I32 sceNetAdhocMatchingCancelTarget(@I32 matchingId: number, @PTR mac: Stream) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
        matching.cancelTarget(mac.readBytes(6));
		return 0;
	}

	/** Delete an Adhoc matching object */
	@nativeFunction(0xF16EAF4F, 150)
    @I32 sceNetAdhocMatchingDelete(@I32 matchingId: number) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (matching.running) return Errors.ERROR_NET_MATCHING_RUNNING;
		this.matchings.delete(matchingId);
		return 0;
	}

	/** Start a matching object */
	@nativeFunction(0x93EF3843, 150)
    @I32 sceNetAdhocMatchingStart(
        @I32 matchingId: number, @I32 evthPri: number, @I32 evthStack: number,
        @I32 inthPri: number, @I32 inthStack: number, @I32 optLen: number,
        @PTR optData: Stream | null
    ) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (matching.running) return Errors.ERROR_NET_MATCHING_RUNNING;
		if (optLen < 0 || optLen > (optData?.available ?? 0)) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		matching.hello = optLen ? optData!.readBytes(optLen).slice() : new Uint8Array(0);
		matching.start();
		return 0;
	}

	/** Stop a matching object */
	@nativeFunction(0x32B156B3, 150)
    @I32 sceNetAdhocMatchingStop(@I32 matchingId: number) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
        matching.stop();
		return 0;
	}
}

export const enum State {
	START,
	JOIN_WAIT_RESPONSE,
	JOIN_WAIT_COMPLETE,
	COMPLETED,
}

export class Matching {
	public id = 0;

	joinMac = '00:00:00:00:00:00';

	constructor(private context: EmulatorContext, public mode: number, public maxPeers: number, public port: number, public bufSize: number, public helloDelay: number, public pingDelay: number, public initCount: number, public msgDelay: number, public callback: number) {
	}

	private static MAC_ALL = new Uint8Array([0, 0, 0, 0, 0, 0]);

	public mac = new Uint8Array([1, 2, 3, 4, 5, 6]);
	public hello = new Uint8Array(0);
	private cancelHello?: () => void;
	private onMessageCancelable: Cancelable | null = null;
	private state = State.START;

	get running() { return this.onMessageCancelable !== null; }

	private sendHello() {
		if (this.state === State.START) this.sendMessage(Event.Hello, Matching.MAC_ALL, this.hello);
		this.cancelHello = this.context.threadManager.clock.schedule(this.helloDelay, () => this.sendHello());
	}

	start() {
		this.state = State.START;
		this.onMessageCancelable = this.context.netManager.onmessage(this.port).add(packet => {
			const event = Event[packet.type as keyof typeof Event];
			if (typeof event === 'number') this.notify(event, packet.mac, packet.payload);
		});
		if (this.mode !== Mode.Client) this.sendHello();
	}

	stop() {
		this.cancelHello?.();
		this.cancelHello = undefined;

		if (this.onMessageCancelable) {
			this.onMessageCancelable.cancel();
			this.onMessageCancelable = null;
		}
	}

	selectTarget(mac: Uint8Array, data: Uint8Array | null) {
        const macstr = mac2string(mac);
        console.info("net.adhoc: selectTarget", macstr);
		// Accept
		if ((this.state == State.JOIN_WAIT_RESPONSE) && (macstr == this.joinMac)) {
			this.state = State.JOIN_WAIT_COMPLETE;
			this.sendMessage(Event.Accept, mac, data);
		}
		// Send a Join request
		else {
			this.state = State.JOIN_WAIT_RESPONSE;
			this.sendMessage(Event.Join, mac, data);
		}
	}

	cancelTarget(mac: Uint8Array) {
		// Cancel
        const macstr = mac2string(mac);
        console.info("net.adhoc: cancelTarget", macstr);
		this.state = State.START;
		this.sendMessage(Event.Cancel, mac, null as any);
	}

	//private messageQueue = [];

	sendMessage(event: Event, tomac: Uint8Array, data: Uint8Array | null) {
		//this.messageQueue.push({ event: event, tomac: ArrayBufferUtils.cloneBytes(tomac), data: ArrayBufferUtils.cloneBytes(data) });
		if (!data) data = new Uint8Array(0);
		if (event != Event.Hello) {
			console.info("net.adhoc: send ->", Event[event], event, ':', mac2string(tomac), ':', Stream.fromUint8Array(data).readString(data.length));
		}

		this.context.netManager.send(this.port, Event[event], tomac, data);
	}

	notify(event: Event, frommac: Uint8Array, data: Uint8Array) {
		if (!data) data = new Uint8Array(0);

		if (event != Event.Hello) {
			console.info("net.adhoc: received <-", Event[event], event, ':', mac2string(frommac), ':', Stream.fromUint8Array(data).readString(data.length));
		}

		switch (event) {
			case Event.Join:
				this.state = State.JOIN_WAIT_RESPONSE;
				this.joinMac = mac2string(frommac);
				break;
		}

        const macPartition = this.context.memoryManager.kernelPartition.allocateLow(8, 'Matching.mac');
        this.context.memory.memset(macPartition.low, 0, macPartition.size);
		this.context.memory.writeUint8Array(macPartition.low, frommac);

        const dataPartition = this.context.memoryManager.kernelPartition.allocateLow(Math.max(8, MathUtils.nextAligned(data.length, 8)), 'Matching.data');
        this.context.memory.memset(dataPartition.low, 0, dataPartition.size);
		this.context.memory.writeUint8Array(dataPartition.low, data);

		//// @TODO: Enqueue callback instead of executing now?

		this.context.callbackManager.executeLater(this.callback, [
			this.id, event, macPartition.low, data.length, data.length ? dataPartition.low : 0
		]);
		//this.context.interop.execute(this.thread.state, this.callback, [
		//	this.id, event, macPartition.low, data.length, data.length ? dataPartition.low : 0
		//]);

		dataPartition.deallocate();
		macPartition.deallocate();

		switch (event) {
			case Event.Accept:
				this.sendMessage(Event.Complete, frommac, data);
				this.state = State.JOIN_WAIT_COMPLETE;
				break;
			case Event.Complete:
				if (this.state == State.JOIN_WAIT_COMPLETE) {
					this.sendMessage(Event.Complete, frommac, data);
					this.state = State.COMPLETED;
				}
				break;
			case Event.Data:
				this.sendMessage(Event.DataConfirm, frommac, null as any);
				break;
			case Event.Disconnect:
			case Event.Left:
				this.state = State.START;
				break;
		}

	}
}

export enum Event {
	Hello = 1, // Hello event. optdata contains data if optlen > 0.
	Join = 2, // Join request. optdata contains data if optlen > 0.
	Left = 3, // Target left matching.
	Reject = 4, // Join request rejected.
	Cancel = 5, // Join request cancelled.
	Accept = 6, // Join request accepted. optdata contains data if optlen > 0.
	Complete = 7, // Matching is complete.
	Timeout = 8, // Ping timeout event.
	Error = 9, // Error event.
	Disconnect = 10, // Peer disconnect event.
	Data = 11, // Data received event. optdata contains data if optlen > 0.
	DataConfirm = 12, // Data acknowledged event.
	DataTimeout = 13, // Data timeout event.
	//InternalPing = 100, // Internal ping message.
}

export const enum Mode {
	Host = 1,
	Client = 2,
	Ptp = 3,
}
