import {Cancelable, mac2string} from "../../global/utils";
import {Stream} from "../../global/stream";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {MemoryPartition, OutOfMemoryError} from "../manager/memory";
import {PspThreadAttributes, Thread} from "../manager/thread";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {registerStateCallback, registerStateTypes} from "../../global/state_callback";
import {ThreadManForUser as VariablePools} from "./threadman/ThreadManForUser_vpl";

const MATCHING_LIMIT = 15;
const MEMBER_SIZE = 12;
const MAC_SIZE = 6;
const MATCHING_CONTEXT_SIZE = 0x70;
const MATCHING_PEER_SIZE = 92;
const HELLO_HEADER_SIZE = 12;
const PING_PACKET_SIZE = 10;
const MATCHING_OPTION_HEADER_SIZE = 4;
const MATCHING_DATA_SEQUENCE_SIZE = 4;
const MATCHING_OPCODE_SIZE = 1;

interface MatchingPacket {
	poolId: number;
	address: number;
	payload: number;
}

interface MatchingCallback {
	event: Event;
	mac: Uint8Array;
	data: Uint8Array;
	packet?: MatchingPacket;
	completeAfter?: boolean;
}

interface MatchingSelection {
	event: Event.Join | Event.Accept;
	mac: Uint8Array;
	length: number;
	options?: MatchingPacket;
	cancelRetry?: () => void;
}

interface MatchingTransmission {
	event: Event.Data | Event.DataConfirm;
	mac: Uint8Array;
	length: number;
	buffer: Uint8Array | MatchingPacket;
	retry?: boolean;
	cancel?: () => void;
}

interface MatchingDataSend {
	id: number;
	mac: Uint8Array;
	payload: Uint8Array;
	deadline: number;
	transmission?: MatchingTransmission;
	cancel?: () => void;
}

export class sceNetAdhocMatching {
	constructor(private context: EmulatorContext) {
	}

	private poolSize?: number;
	private poolId?: number;
	// Older save states reserved a partition directly.
	private pool?: MemoryPartition;
	private poolPeak = 0;
	private readonly matchings = new Map<number, Matching>();
	private nextId = 1;
	private nextPort = 0x1000;

	private get variablePools() {
		return this.context.moduleManager.getByName('ThreadManForUser').getInstance(VariablePools)!;
	}

	private get matchingPool() {
		return this.poolId === undefined ? undefined : this.variablePools.getPool(this.poolId);
	}

	allocateFromMatchingPool(size: number) {
		const pool = this.matchingPool;
		if (!pool) return undefined;
		const address = pool.tryAllocate(size);
		if (address !== undefined) this.poolPeak = Math.max(this.poolPeak ?? 0, pool.capacity - pool.freeSize);
		return address;
	}

	/** Initialise the Adhoc matching library */
	@nativeFunction(0x2A2A1E07, 150)
	@I32 sceNetAdhocMatchingInit(@THREAD thread: Thread, @U32 memSize: number) {
		if (this.poolSize !== undefined) return Errors.ERROR_NET_MATCHING_ALREADY_INITIALIZED;
		const id = this.variablePools.sceKernelCreateVpl('SceNetAdhocMatchingMemoryPool', 2, 0, memSize, thread);
		const pool = this.variablePools.getPool(id);
		if (!pool) return id;
		this.poolId = id;
		this.poolSize = pool.capacity;
		this.context.threadManager.clock.advanceMicroseconds(91);
		return 0;
	}

	/** Terminate the Adhoc matching library */
	@nativeFunction(0x7945ECDA, 150)
    @I32 sceNetAdhocMatchingTerm(@THREAD thread: Thread) {
		const wake = this.terminate(thread);
		this.context.threadManager.clock.advanceMicroseconds(36);
		return thread.rescheduleAfterWake(wake);
	}

	terminate(thread: Thread) {
		for (const matching of this.matchings.values()) matching.stop();
		this.matchings.clear();
		const id = this.poolId;
		this.poolId = undefined;
		this.pool?.deallocate();
		this.pool = undefined;
		this.poolSize = undefined;
		this.nextPort = 0x1000;
		return id !== undefined && this.variablePools.deletePool(id, thread.priority) === true;
	}

	@nativeFunction(0x40F8F435, 150)
	@I32 sceNetAdhocMatchingGetPoolMaxAlloc() {
		return this.poolPeak ?? 0;
	}

	@nativeFunction(0x9C5CFB7D, 150)
	@I32 sceNetAdhocMatchingGetPoolStat(@PTR output: Stream | null) {
		if (this.poolSize === undefined) return Errors.ERROR_NET_MATCHING_NOT_INITIALIZED;
		if (!output || output.available < 12) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		output.writeInt32(this.poolSize);
		output.writeInt32(this.poolPeak ?? 0);
		output.writeInt32(this.matchingPool?.freeSize ?? this.pool?.getTotalFreeMemory() ?? this.poolSize);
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
		if (port && this.portInUse(port)) return Errors.ERROR_NET_MATCHING_PORT_IN_USE;
		let id: number;
		do {
			id = this.nextId;
			this.nextId = id === MATCHING_LIMIT ? 1 : id + 1;
		} while (this.matchings.has(id));

		let allocations: readonly [number, number] | undefined;
		let receiveAllocation: MemoryPartition | undefined;
		if (this.poolId !== undefined) {
			const pool = this.matchingPool;
			const record = this.allocateFromMatchingPool(MATCHING_CONTEXT_SIZE);
			if (!pool || record === undefined) return Errors.ERROR_NET_MATCHING_NO_SPACE;
			const buffer = this.allocateFromMatchingPool(bufSize);
			if (buffer === undefined) {
				pool.free(record);
				return Errors.ERROR_NET_MATCHING_NO_SPACE;
			}
			allocations = [record, buffer];
		} else if (this.pool) {
			try {
				receiveAllocation = this.pool.allocateLow(Math.ceil(bufSize / 4) * 4, 'Matching receive buffer', 4);
			} catch (error) {
				if (error instanceof OutOfMemoryError) return Errors.ERROR_NET_MATCHING_NO_SPACE;
				throw error;
			}
			this.poolPeak = Math.max(this.poolPeak, this.poolSize - this.pool.getTotalFreeMemory());
		}
		if (!port) {
			do {
				port = this.nextPort;
				this.nextPort = port === 0x7FFF ? 0x1000 : port + 1;
			} while (this.portInUse(port));
		}
		const matching = new Matching(this.context, mode, maxPeers, port, bufSize, helloDelay, pingDelay, initCount, msgDelay,
			callback, receiveAllocation, allocations);
		matching.id = id;
		this.matchings.set(id, matching);
		this.context.threadManager.clock.advanceMicroseconds(54);
		return matching.id;
	}

	private portInUse(port: number) {
		for (const matching of this.matchings.values()) if (matching.port === port) return true;
		return false;
	}

	/** Select a matching target */
	@nativeFunction(0x5E3D4B79, 150)
    @I32 sceNetAdhocMatchingSelectTarget(
        @I32 matchingId: number, @PTR macStream: Stream | null,
        @I32 dataLength: number, @PTR dataPointer: Stream | null, @THREAD thread: Thread
    ) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!macStream || macStream.available < 6) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		if (dataLength < 0 || dataLength > (dataPointer?.available ?? 0)) return Errors.ERROR_NET_MATCHING_INVALID_OPTION_LENGTH;
		const mac = macStream.readBytes(6);
		if (!matching.knows(mac)) return Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET;
		return matching.selectTarget(thread, mac, dataLength ? dataPointer!.readBytes(dataLength) : null);
	}

	@nativeFunction(0xEA3C6108, 150)
    @I32 sceNetAdhocMatchingCancelTarget(@I32 matchingId: number, @PTR mac: Stream | null, @THREAD thread: Thread) {
		return this.cancelTarget(thread, matchingId, mac, 0, null);
	}

	@nativeFunction(0x8F58BEDF, 150)
	@I32 sceNetAdhocMatchingCancelTargetWithOpt(@I32 matchingId: number, @PTR mac: Stream | null,
		@I32 length: number, @PTR data: Stream | null, @THREAD thread: Thread) {
		return this.cancelTarget(thread, matchingId, mac, length, data);
	}

	private cancelTarget(thread: Thread, matchingId: number, mac: Stream | null, length: number, data: Stream | null) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!mac || mac.available < 6) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		if (length < 0 || length > (data?.available ?? 0)) return Errors.ERROR_NET_MATCHING_INVALID_OPTION_LENGTH;
		const address = mac.readBytes(6);
		if (!matching.knows(address)) return Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET;
		return matching.cancelTarget(thread, address, length ? data!.readBytes(length) : null);
	}

	/** Delete an Adhoc matching object */
	@nativeFunction(0xF16EAF4F, 150)
    @I32 sceNetAdhocMatchingDelete(@THREAD thread: Thread, @I32 matchingId: number) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (matching.running) return Errors.ERROR_NET_MATCHING_RUNNING;
		const pool = this.matchingPool;
		let wake = false;
		if (matching.poolAllocations && pool) {
			const [record, buffer] = matching.poolAllocations;
			pool.free(buffer);
			pool.free(record);
			wake = pool.handoff(thread.priority);
		}
		matching.receiveAllocation?.deallocate();
		this.matchings.delete(matchingId);
		this.context.threadManager.clock.advanceMicroseconds(10);
		return thread.rescheduleAfterWake(wake);
	}

	/** Start a matching object */
	@nativeFunction(0x93EF3843, 150)
    @I32 sceNetAdhocMatchingStart(
        @I32 matchingId: number, @I32 evthPri: number, @I32 evthStack: number,
        @I32 _inthPri: number, @I32 inthStack: number, @I32 optLen: number, @PTR optData: Stream | null, @THREAD thread: Thread
    ) {
        return this.start(thread, matchingId, evthPri, evthStack, 2, inthStack, 2, optLen, optData);
	}

	@nativeFunction(0xE8454C65, 150)
	@I32 sceNetAdhocMatchingStart2(
		@I32 matchingId: number, @I32 evthPri: number, @I32 evthStack: number, @I32 evthPartition: number,
		@I32 _inthPri: number, @I32 inthStack: number, @I32 inthPartition: number, @I32 optLen: number, @PTR optData: Stream | null,
		@THREAD thread: Thread
	) {
		return this.start(thread, matchingId, evthPri, evthStack, evthPartition, inthStack, inthPartition, optLen, optData);
	}

	private start(thread: Thread, matchingId: number, evthPri: number, evthStack: number, evthPartition: number,
		inthStack: number, inthPartition: number, optLen: number, optData: Stream | null) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (matching.running) return Errors.ERROR_NET_MATCHING_RUNNING;
		if (evthStack < 0x100 || inthStack < 0x100) return Errors.ERROR_NET_MATCHING_STACK_TOO_SHORT;
		if (evthPartition < 1 || evthPartition > 6 || inthPartition < 1 || inthPartition > 6) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (optLen < 0 || optLen > (optData?.available ?? 0)) return Errors.ERROR_NET_MATCHING_INVALID_OPTION_LENGTH;
		let helloAllocation: number | undefined;
		if (this.poolId !== undefined && matching.mode !== Mode.Client) {
			helloAllocation = this.allocateFromMatchingPool(HELLO_HEADER_SIZE + optLen);
			if (helloAllocation === undefined) return Errors.ERROR_NET_MATCHING_NO_SPACE;
		}
		// The firmware still starts the session if its keepalive buffer does not fit.
		const pingAllocation = this.allocateFromMatchingPool(PING_PACKET_SIZE);
		const hello = optLen && matching.mode !== Mode.Client ? optData!.readBytes(optLen).slice() : new Uint8Array(0);
		const result = matching.start(evthPri, evthStack, this.context.memoryManager.memoryPartitionsUid[evthPartition], hello);
		if (result !== 0) {
			return thread.rescheduleAfterWake(this.freeMatchingBuffers(thread.priority, [pingAllocation, helloAllocation]), result);
		}
		matching.helloAllocation = helloAllocation;
		matching.pingAllocation = pingAllocation;
		this.context.threadManager.clock.advanceMicroseconds(413);
		return 0;
	}

	allocateMatchingPacket(header: number, data: Uint8Array): MatchingPacket | undefined {
		const poolId = this.poolId;
		if (poolId === undefined) return undefined;
		const address = this.allocateFromMatchingPool(header + data.length);
		if (address === undefined) return undefined;
		const payload = address + header;
		this.context.memory.writeUint8Array(payload, data);
		return {poolId, address, payload};
	}

	freeMatchingPackets(priority: number, packets: readonly MatchingPacket[]) {
		return this.freeMatchingBuffers(priority, packets.filter(packet => packet.poolId === this.poolId).map(packet => packet.address));
	}

	freeMatchingBuffers(priority: number, addresses: readonly (number | undefined)[]) {
		const pool = this.matchingPool;
		if (!pool) return false;
		let freed = false;
		for (const address of addresses) {
			if (address !== undefined && pool.free(address)) freed = true;
		}
		return freed && pool.handoff(priority);
	}

	@nativeFunction(0xB5D96C2A, 150)
	@I32 sceNetAdhocMatchingGetHelloOpt(@I32 matchingId: number, @PTR length: Stream | null, @PTR output: Stream | null) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!length || length.available < 4) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		this.context.threadManager.clock.advanceMicroseconds(1);
		const hello = matching.hello;
		const optionSize = hello.length ? hello.length + 16 : 0;
		if (!output) {
			length.writeInt32(optionSize);
			return 0;
		}
		const capacity = length.readInt32();
		if (capacity < 0) return Errors.ERROR_NET_MATCHING_INVALID_OPTION_LENGTH;
		const size = Math.min(optionSize, capacity, output.available);
		const options = new Uint8Array(size);
		options.set(hello.subarray(0, size));
		if (size > hello.length) options[hello.length] = 1;
		output.writeBytes(options);
		return 0;
	}

	@nativeFunction(0xB58E61B7, 150)
	@I32 sceNetAdhocMatchingSetHelloOpt(@I32 matchingId: number, @I32 length: number, @PTR data: Stream | null, @THREAD thread: Thread) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (matching.mode === Mode.Client) return Errors.ERROR_NET_MATCHING_INVALID_MODE;
		if (length < 0 || length > (data?.available ?? 0)) return Errors.ERROR_NET_MATCHING_INVALID_OPTION_LENGTH;
		// The replacement must fit while the old announcement is still live.
		const allocation = this.allocateFromMatchingPool(HELLO_HEADER_SIZE + length);
		if (this.poolId !== undefined && allocation === undefined) return Errors.ERROR_NET_MATCHING_NO_SPACE;
		const previous = matching.helloAllocation;
		matching.helloAllocation = allocation;
		matching.hello = length ? data!.readBytes(length).slice() : new Uint8Array(0);
		this.context.threadManager.clock.advanceMicroseconds(13 + length * 0.01);
		return thread.rescheduleAfterWake(this.freeMatchingBuffers(thread.priority, [previous]));
	}

	@nativeFunction(0xC58BCD9E, 150)
	@I32 sceNetAdhocMatchingGetMembers(@I32 matchingId: number, @PTR size: Stream | null, @U32 address: number) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!size || size.available < 4) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		const members = matching.getMembers();
		this.context.threadManager.clock.advanceMicroseconds(3.5 + members.length * 0.55);
		if (!address) {
			size.writeInt32(members.length * MEMBER_SIZE);
			return 0;
		}
		const memory = this.context.memory;
		if (!memory.isValidAddress(address)) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		const capacity = Math.min(size.slice().readInt32(), memory.availableAfterAddress(address));
		const count = Math.min(members.length, Math.max(0, Math.floor(capacity / MEMBER_SIZE)));
		size.writeInt32(count * MEMBER_SIZE);
		if (!count) return 0;
		const output = memory.getPointerStream(address, count * MEMBER_SIZE)!;
		for (let index = 0; index < count; index++) {
			output.writeUInt32(index + 1 < count ? address + (index + 1) * MEMBER_SIZE : 0);
			output.writeBytes(members[index]);
			output.writeUInt16(0);
		}
		return 0;
	}

	@nativeFunction(0xF79472D7, 150)
	@I32 sceNetAdhocMatchingSendData(@I32 matchingId: number, @PTR mac: Stream | null, @I32 length: number, @PTR data: Stream | null) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!mac || mac.available < 6) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		if (!data || length <= 0 || length > data.available) return Errors.ERROR_NET_MATCHING_INVALID_DATA_LENGTH;
		const peer = mac.readBytes(6);
		if (!matching.knows(peer)) return Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET;
		return matching.sendData(peer, data.readBytes(length));
	}

	@nativeFunction(0xEC19337D, 150)
	@I32 sceNetAdhocMatchingAbortSendData(@I32 matchingId: number, @PTR mac: Stream | null) {
		const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (!matching.running) return Errors.ERROR_NET_MATCHING_NOT_RUNNING;
		if (!mac || mac.available < 6) return Errors.ERROR_NET_MATCHING_INVALID_ARGUMENT;
		const peer = mac.readBytes(6);
		if (!matching.knows(peer)) return Errors.ERROR_NET_MATCHING_UNKNOWN_TARGET;
		matching.abortSend(peer);
		return 0;
	}

	/** Stop a matching object */
	@nativeFunction(0x32B156B3, 150)
    @I32 sceNetAdhocMatchingStop(@I32 matchingId: number, @THREAD thread: Thread) {
        const matching = this.matchings.get(matchingId);
		if (!matching) return Errors.ERROR_NET_MATCHING_INVALID_ID;
		if (matching.running) this.context.threadManager.clock.advanceMicroseconds(369);
		return thread.rescheduleAfterWake(this.freeMatchingBuffers(thread.priority, matching.stop()));
	}
}

export const enum State {
	START,
	JOIN_REQUESTED,
	JOIN_RECEIVED,
	JOIN_WAIT_COMPLETE,
	COMPLETED,
}

export class Matching {
	public id = 0;

	joinMac = '00:00:00:00:00:00';

	private static readonly retrySelection = registerStateCallback('matching.retrySelection', (matching: Matching) => {
		const selection = matching.outgoingSelection;
		if (!selection || !matching.running) return;
		selection.cancelRetry = undefined;
		matching.transmitSelection(selection, Infinity);
	});

	private static readonly transmit = registerStateCallback('matching.transmit',
		({matching, transmission}: {matching: Matching; transmission: MatchingTransmission}) => {
			if (!matching.transmissions?.delete(transmission)) return;
			const {event, mac, length, buffer} = transmission;
			const address = mac2string(mac);
			try {
				if (event === Event.Data) {
					const send = matching.sending.get(address);
					if (send?.transmission === transmission) send.transmission = undefined;
					else if (transmission.retry) return;
				}
				if (!matching.running || !matching.isConnected(address)) return;
				const data = buffer instanceof Uint8Array ? buffer : matching.context.memory.readBytes(buffer.payload, length).slice();
				matching.sendMessage(event, mac, data);
			} finally {
				if (!(buffer instanceof Uint8Array)) matching.matchingLibrary.freeMatchingPackets(Infinity, [buffer]);
			}
		});

	private static readonly retryData = registerStateCallback('matching.retryData',
		({matching, address, id}: {matching: Matching; address: string; id: number}) => matching.advanceDataSend(address, id));

	constructor(private context: EmulatorContext, public mode: number, public maxPeers: number, public port: number,
		public bufSize: number, public helloDelay: number, public pingDelay: number, public initCount: number,
		public msgDelay: number, public callback: number, readonly receiveAllocation?: MemoryPartition,
		readonly poolAllocations?: readonly [number, number]) {
	}

	private static MAC_ALL = new Uint8Array([0, 0, 0, 0, 0, 0]);

	public mac = new Uint8Array([1, 2, 3, 4, 5, 6]);
	public hello = new Uint8Array(0);
	helloAllocation?: number;
	pingAllocation?: number;
	private readonly candidates = new Set<string>();
	private peerAllocations?: number[];
	private readonly members = new Map<string, {mac: Uint8Array, cancelTimeout: () => void}>();
	private readonly sending = new Map<string, MatchingDataSend>();
	private receivedData?: Map<string, number>;
	private transmissions?: Set<MatchingTransmission>;
	private nextDataId = 0;
	private transmitUntil = 0;
	private cancelHello?: () => void;
	private cancelPing?: () => void;
	private parentFirstAt = Infinity;
	private roster?: Uint8Array[];
	private hostRequests?: Set<string>;
	private establishedByAccept?: string;
	private outgoingSelection?: MatchingSelection;
	private onMessageCancelable: Cancelable | null = null;
	private eventThread?: Thread;
	private readonly callbackBuffers = new Map<Thread, MemoryPartition>();
	private callbackPackets?: Map<Thread, MatchingPacket>;
	private readonly pendingCallbacks: MatchingCallback[] = [];
	private state = State.START;

	get running() { return this.onMessageCancelable !== null; }
	private get keepaliveInterval() { return this.pingDelay > 0 ? this.pingDelay : 2000000; }
	private get matchingLibrary() {
		return this.context.moduleManager.getByName('sceNetAdhocMatching').getInstance(sceNetAdhocMatching)!;
	}

	getMembers() {
		const local = this.context.netManager.mac;
		const peers = Array.from(this.members.values(), member => member.mac);
		if (this.mode === Mode.Host) return [local, ...peers.reverse()];
		if (this.mode === Mode.Client && this.roster) return this.roster;
		return this.mode === Mode.Client && this.context.threadManager.clock.microseconds >= this.parentFirstAt
			? [...peers, local] : [local, ...peers];
	}

	private get hasRoom() { return this.members.size + 1 < this.maxPeers; }

	private sendHello() {
		const advertising = this.mode === Mode.Host ? this.hasRoom : this.state === State.START;
		if (advertising) this.sendMessage(Event.Hello, Matching.MAC_ALL, this.hello);
		this.cancelHello = this.context.threadManager.clock.schedule(this.helloDelay, () => this.sendHello());
	}

	private schedulePing() {
		this.cancelPing = this.context.threadManager.clock.schedule(this.keepaliveInterval, () => {
			for (const member of this.members.values()) this.sendMessage(Event.InternalPing, member.mac, null);
			if (this.mode === Mode.Host) this.sendRoster();
			this.schedulePing();
		});
	}

	private sendRoster() {
		if (!this.members.size && !this.roster) return;
		const roster = this.getMembers();
		const data = new Uint8Array(roster.length * MAC_SIZE);
		roster.forEach((mac, index) => data.set(mac, index * MAC_SIZE));
		if (!this.storeRoster(roster, data)) return;
		for (const member of this.members.values()) this.sendMessage(Event.InternalRoster, member.mac, data);
	}

	private storeRoster(roster: Uint8Array[], data: Uint8Array, priority = Infinity) {
		if (this.roster?.length === roster.length &&
			roster.every((mac, index) => mac2string(mac) === mac2string(this.roster![index]))) return true;
		if (this.poolAllocations) {
			const packet = this.matchingLibrary.allocateMatchingPacket(MATCHING_OPTION_HEADER_SIZE, data);
			if (!packet) return false;
			const previous = this.pingAllocation;
			this.pingAllocation = packet.address;
			this.matchingLibrary.freeMatchingBuffers(priority, [previous]);
		}
		this.roster = roster;
		return true;
	}

	private receiveRoster(address: string, data: Uint8Array) {
		if (this.mode !== Mode.Client || !this.members.has(address) ||
			data.length < 2 * MAC_SIZE || data.length > 16 * MAC_SIZE || data.length % MAC_SIZE) return;
		const roster = Array.from({length: data.length / MAC_SIZE}, (_, index) => data.slice(index * MAC_SIZE, (index + 1) * MAC_SIZE));
		const addresses = new Set(roster.map(mac2string));
		if (mac2string(roster[0]) !== address || !addresses.has(mac2string(this.context.netManager.mac)) ||
			addresses.size !== roster.length) return;
		if (this.storeRoster(roster, data)) this.finishDataOutsideRoster(addresses);
	}

	private finishDataOutsideRoster(roster?: Set<string>) {
		for (const address of this.sending.keys()) if (!roster?.has(address)) this.finishData(address);
		const receivedData = this.receivedData;
		if (receivedData) for (const address of receivedData.keys()) if (!roster?.has(address)) receivedData.delete(address);
	}

	private refreshMember(address: string, mac: Uint8Array) {
		this.members.get(address)?.cancelTimeout();
		const timeout = this.keepaliveInterval * Math.max(1, this.initCount);
		const cancelTimeout = this.context.threadManager.clock.schedule(timeout, () => {
			this.leavePeer(address);
			this.notify(Event.Timeout, mac, new Uint8Array(0));
		});
		this.members.set(address, {mac, cancelTimeout});
	}

	private removeMember(address: string) {
		this.finishData(address);
		this.receivedData?.delete(address);
		this.members.get(address)?.cancelTimeout();
		if (this.establishedByAccept === address) this.establishedByAccept = undefined;
		this.members.delete(address);
	}

	private establishMember(address: string, mac: Uint8Array) {
		this.refreshMember(address, mac);
		this.parentFirstAt = this.context.threadManager.clock.microseconds + this.keepaliveInterval;
		this.state = State.COMPLETED;
	}

	start(eventPriority: number, stackSize: number, partition: MemoryPartition, hello: Uint8Array<ArrayBuffer>) {
		if (this.callback) {
			const manager = this.context.threadManager;
			const attributes = partition === manager.memoryManager.kernelPartition ? PspThreadAttributes.Kernel : 0;
			try {
				this.eventThread = manager.create('SceNetAdhocMatchingEvent', 0, eventPriority, Math.max(stackSize, 0x200), attributes, partition);
			} catch (error) {
				if (error instanceof OutOfMemoryError) return Errors.ERROR_NET_MATCHING_NO_SPACE;
				throw error;
			}
			const thread = this.eventThread;
			thread.prepareStart(0, 0);
			thread.onExit = () => {
				this.releaseCallbackBuffer(thread);
				if (this.eventThread === thread) {
					this.eventThread = undefined;
					this.matchingLibrary.freeMatchingPackets(thread.priority, this.takePendingCallbackPackets());
				}
			};
			thread.kernelEntry = () => this.dispatchCallback(thread);
			thread.start();
		}
		this.hello = hello;
		this.state = State.START;
		this.onMessageCancelable = this.context.netManager.onmessage(this.port).add(packet => {
			const event = Event[packet.type as keyof typeof Event];
			if (typeof event === 'number') this.notify(event, packet.mac, packet.payload);
		});
		if (this.mode !== Mode.Client) this.sendHello();
		this.schedulePing();
		return 0;
	}

	stop() {
		if (this.running) this.sendMessage(Event.Disconnect, Matching.MAC_ALL, null);
		this.cancelHello?.();
		this.cancelHello = undefined;
		this.cancelPing?.();
		this.cancelPing = undefined;
		this.parentFirstAt = Infinity;
		this.establishedByAccept = undefined;
		this.roster = undefined;
		this.hostRequests?.clear();
		this.candidates.clear();
		for (const member of this.members.values()) member.cancelTimeout();
		this.members.clear();
		for (const send of this.sending.values()) send.cancel?.();
		this.sending.clear();
		this.receivedData?.clear();
		const transmissionPackets: number[] = [];
		for (const transmission of this.transmissions ?? []) {
			transmission.cancel?.();
			if (!(transmission.buffer instanceof Uint8Array)) transmissionPackets.push(transmission.buffer.address);
		}
		this.transmissions?.clear();
		this.transmitUntil = 0;

		if (this.onMessageCancelable) {
			this.onMessageCancelable.cancel();
			this.onMessageCancelable = null;
		}
		const queuedPackets = this.takePendingCallbackPackets();
		const selectionOptions = this.takeSelection()?.options;
		const thread = this.eventThread;
		this.eventThread = undefined;
		if (thread && (!thread.inCallback || this.context.threadManager.current !== thread)) this.stopEventThread(thread);
		const allocations = [
			this.pingAllocation, this.helloAllocation, selectionOptions?.address,
			...(this.peerAllocations ?? []), ...queuedPackets.map(packet => packet.address), ...transmissionPackets,
		];
		this.helloAllocation = undefined;
		this.pingAllocation = undefined;
		this.peerAllocations = undefined;
		return allocations;
	}

	private takePendingCallbackPackets() {
		const packets = this.pendingCallbacks.flatMap(callback => callback.packet ? [callback.packet] : []);
		this.pendingCallbacks.length = 0;
		return packets;
	}

	private stopEventThread(thread: Thread) {
		thread.stop('Matching event thread stopped');
		thread.delete();
	}

	private releaseCallbackBuffer(thread: Thread) {
		const args = this.callbackBuffers.get(thread);
		if (args) {
			this.callbackBuffers.delete(thread);
			args.deallocate();
		}
		const packet = this.callbackPackets?.get(thread);
		if (packet) {
			this.callbackPackets!.delete(thread);
			this.matchingLibrary.freeMatchingPackets(thread.priority, [packet]);
		}
	}

	private dispatchCallback(thread: Thread) {
		const callback = this.pendingCallbacks.shift();
		if (!callback) {
			thread.suspend();
			return;
		}
		const {event, mac, data, packet, completeAfter} = callback;
		const memory = this.context.memory;
		if (packet) (this.callbackPackets ??= new Map()).set(thread, packet);
		const size = packet ? 8 : 8 + MathUtils.nextAligned(data.length, 8);
		const args = this.context.memoryManager.kernelPartition.allocateLow(size, 'Matching callback');
		this.callbackBuffers.set(thread, args);
		memory.memset(args.low, 0, args.size);
		memory.writeUint8Array(args.low, mac);
		if (!packet && data.length) memory.writeUint8Array(args.low + 8, data);
		const payload = data.length ? packet?.payload ?? args.low + 8 : 0;
		thread.kernelEntry = undefined;
		thread.beginCallback(this.callback, [this.id, event, args.low, data.length, payload], () => {
			if (completeAfter && this.eventThread === thread) {
				// Accept and the local Complete callback share the incoming packet.
				this.callbackPackets?.delete(thread);
				this.pendingCallbacks.unshift({event: Event.Complete, mac, data: new Uint8Array(0), packet});
			}
			this.releaseCallbackBuffer(thread);
			if (this.eventThread !== thread) this.stopEventThread(thread);
			else thread.kernelEntry = () => this.dispatchCallback(thread);
		});
	}

	knows(mac: Uint8Array) {
		const address = mac2string(mac);
		return this.candidates.has(address) || this.isConnected(address);
	}

	private isConnected(address: string) {
		return this.members.has(address) || (this.mode === Mode.Client && address !== mac2string(this.context.netManager.mac) &&
			this.roster?.some(mac => mac2string(mac) === address));
	}

	private rememberPeer(address: string) {
		if (this.candidates.has(address)) return true;
		if (this.poolAllocations) {
			const allocation = this.matchingLibrary.allocateFromMatchingPool(MATCHING_PEER_SIZE);
			if (allocation === undefined) return false;
			(this.peerAllocations ??= []).push(allocation);
		}
		this.candidates.add(address);
		return true;
	}

	// ACKs and matching data share the transmitter. A reply queued by the
	// receive callback must wait for the acknowledgment to leave the radio.
	private queueTransmission(transmission: MatchingTransmission) {
		const clock = this.context.threadManager.clock;
		this.transmitUntil = Math.max(clock.microseconds, this.transmitUntil) + 1350 + transmission.length * 0.9;
		(this.transmissions ??= new Set()).add(transmission);
		transmission.cancel = clock.schedule(this.transmitUntil - clock.microseconds, Matching.transmit({matching: this, transmission}));
	}

	sendData(mac: Uint8Array, data: Uint8Array) {
		const address = mac2string(mac);
		if (!this.isConnected(address)) return Errors.ERROR_NET_MATCHING_NOT_ESTABLISHED;
		if (this.sending.has(address)) return Errors.ERROR_NET_MATCHING_DATA_BUSY;
		const id = this.nextDataId >>> 0;
		const payload = new Uint8Array(data.length + MATCHING_DATA_SEQUENCE_SIZE);
		new DataView(payload.buffer).setUint32(0, id, true);
		payload.set(data, MATCHING_DATA_SEQUENCE_SIZE);
		const destination = mac.slice();
		const transmission = this.prepareDataTransmission(destination, payload);
		if (!transmission) return Errors.ERROR_NET_MATCHING_NO_SPACE;
		const timeout = Math.min(0x7FFFFFFF, this.msgDelay * Math.max(1, this.initCount));
		const clock = this.context.threadManager.clock;
		clock.advanceMicroseconds(150 + data.byteLength * 0.015);
		this.nextDataId = (id + 1) >>> 0;
		const send: MatchingDataSend = {id, mac: destination, payload, deadline: clock.microseconds + timeout, transmission};
		this.sending.set(address, send);
		this.scheduleDataTick(address, send, timeout);
		this.queueTransmission(transmission);
		return 0;
	}

	private prepareDataTransmission(mac: Uint8Array, payload: Uint8Array, retry = false): MatchingTransmission | undefined {
		let buffer: Uint8Array | MatchingPacket = payload;
		if (this.poolAllocations) {
			// Reserve the wire opcode along with the payload until the transmitter hands it off.
			const packet = this.matchingLibrary.allocateMatchingPacket(MATCHING_OPCODE_SIZE, payload);
			if (!packet) return undefined;
			buffer = packet;
		}
		return {event: Event.Data, mac, length: payload.length, buffer, retry};
	}

	private scheduleDataTick(address: string, send: MatchingDataSend, remaining: number) {
		send.cancel = this.context.threadManager.clock.schedule(Math.min(this.msgDelay, remaining),
			Matching.retryData({matching: this, address, id: send.id}));
	}

	private advanceDataSend(address: string, id: number) {
		const send = this.sending.get(address);
		if (!send || send.id !== id) return;
		const remaining = send.deadline - this.context.threadManager.clock.microseconds;
		if (remaining <= 0) {
			this.finishData(address);
			this.notify(Event.DataTimeout, send.mac, new Uint8Array(0));
			return;
		}
		if (!send.transmission) {
			const transmission = this.prepareDataTransmission(send.mac, send.payload, true);
			if (transmission) {
				send.transmission = transmission;
				this.queueTransmission(transmission);
			}
		}
		this.scheduleDataTick(address, send, remaining);
	}

	abortSend(mac: Uint8Array) {
		// The initial packet has already been accepted by the transmitter.
		this.finishData(mac2string(mac));
	}

	private finishData(address: string) {
		const send = this.sending.get(address);
		if (!send) return;
		send.cancel?.();
		this.sending.delete(address);
		const transmission = send.transmission;
		if (!transmission?.retry || !this.transmissions?.delete(transmission)) return;
		transmission.cancel?.();
		const {buffer} = transmission;
		if (!(buffer instanceof Uint8Array)) this.matchingLibrary.freeMatchingPackets(this.context.threadManager.current?.priority ?? Infinity, [buffer]);
	}

	selectTarget(thread: Thread, mac: Uint8Array, data: Uint8Array | null) {
		const address = mac2string(mac);
		if (this.isConnected(address)) return Errors.ERROR_NET_MATCHING_ALREADY_ESTABLISHED;
		if (this.state === State.JOIN_REQUESTED || this.state === State.JOIN_WAIT_COMPLETE) {
			return Errors.ERROR_NET_MATCHING_REQUEST_IN_PROGRESS;
		}
		const accepting = this.hasIncomingRequest(address);
		if (this.mode === Mode.Host) {
			if (!accepting) return Errors.ERROR_NET_MATCHING_TARGET_NOT_READY;
			if (!this.hasRoom) return Errors.ERROR_NET_MATCHING_EXCEED_MAXNUM;
		}
		let options: MatchingPacket | undefined;
		if (this.poolAllocations && data?.length) {
			options = this.matchingLibrary.allocateMatchingPacket(0, data);
			if (!options) return Errors.ERROR_NET_MATCHING_NO_SPACE;
		}
		const event = accepting ? Event.Accept : Event.Join;
		this.hostRequests?.delete(address);
		this.joinMac = address;
		this.state = accepting ? State.JOIN_WAIT_COMPLETE : State.JOIN_REQUESTED;
		if (this.poolAllocations) {
			const selection: MatchingSelection = {event, mac: mac.slice(), length: data?.length ?? 0, options};
			this.outgoingSelection = selection;
			return thread.rescheduleAfterWake(this.transmitSelection(selection, thread.priority));
		}
		this.sendMessage(event, mac, data);
		return 0;
	}

	private transmitSelection(selection: MatchingSelection, priority: number) {
		const {event, mac, options, length} = selection;
		const data = options ? this.context.memory.readBytes(options.payload, length) : new Uint8Array(0);
		const packet = this.matchingLibrary.allocateMatchingPacket(MATCHING_OPTION_HEADER_SIZE, data);
		if (!packet) {
			this.scheduleSelectionRetry(selection);
			return false;
		}
		// The transport owns its copy after the temporary guest packet is released.
		const payload = this.context.memory.readBytes(packet.payload, length).slice();
		const wake = this.matchingLibrary.freeMatchingPackets(priority, [packet]);
		this.scheduleSelectionRetry(selection);
		this.sendMessage(event, mac, payload);
		return wake;
	}

	private scheduleSelectionRetry(selection: MatchingSelection) {
		const delay = Math.max(1, this.msgDelay);
		selection.cancelRetry = this.context.threadManager.clock.schedule(delay, Matching.retrySelection(this));
	}

	private takeSelection() {
		const selection = this.outgoingSelection;
		this.outgoingSelection = undefined;
		selection?.cancelRetry?.();
		return selection;
	}

	private releaseSelection(priority = this.context.threadManager.current?.priority ?? Infinity) {
		const options = this.takeSelection()?.options;
		return options !== undefined && this.matchingLibrary.freeMatchingPackets(priority, [options]);
	}

	cancelTarget(thread: Thread, mac: Uint8Array, data: Uint8Array | null) {
		const address = mac2string(mac);
		const incoming = this.hasIncomingRequest(address);
		const confirming = address === this.joinMac && this.state === State.JOIN_WAIT_COMPLETE;
		const pending = incoming || confirming || (address === this.joinMac && this.state === State.JOIN_REQUESTED);
		const member = this.members.has(address);
		if (!pending && !member) return 0;
		const event = member || confirming ? Event.Left : incoming ? Event.Reject : Event.Cancel;

		let wakePacket = false;
		let payload = data;
		if (this.poolAllocations) {
			// Firmware tries the wire allocation while the old selection options are still live.
			const packet = this.matchingLibrary.allocateMatchingPacket(MATCHING_OPTION_HEADER_SIZE, data ?? new Uint8Array(0));
			if (packet) {
				payload = this.context.memory.readBytes(packet.payload, data?.length ?? 0).slice();
				wakePacket = this.matchingLibrary.freeMatchingPackets(thread.priority, [packet]);
			} else {
				// An unsent rejection leaves the incoming request available for a later call.
				if (event === Event.Reject) return 0;
				payload = null;
			}
		}
		const wakeSelection = this.leavePeer(address, thread.priority);
		if (!this.poolAllocations || payload !== null) this.sendMessage(event, mac, payload);
		return thread.rescheduleAfterWake(wakePacket || wakeSelection);
	}

	private leavePeer(address: string, priority?: number) {
		this.hostRequests?.delete(address);
		this.removeMember(address);
		if (address !== this.joinMac) {
			if (this.state === State.COMPLETED && !this.members.size) this.state = State.START;
			return false;
		}
		if (this.mode === Mode.Client && this.roster) {
			this.finishDataOutsideRoster();
			const local = this.context.netManager.mac;
			this.storeRoster([local], local, priority);
			this.roster = undefined;
		}
		this.state = this.members.size ? State.COMPLETED : State.START;
		return this.releaseSelection(priority);
	}

	private hasIncomingRequest(address: string) {
		return this.hostRequests?.has(address) || (this.state === State.JOIN_RECEIVED && address === this.joinMac);
	}

	private sendMessage(event: Event, mac: Uint8Array, data: Uint8Array | null) {
		this.context.netManager.send(this.port, Event[event], mac, data ?? new Uint8Array(0));
	}

	private queueCallback(event: Event, mac: Uint8Array, data: Uint8Array, header?: number, completeAfter?: boolean) {
		const thread = this.eventThread;
		if (!thread) return true;
		let packet: MatchingPacket | undefined;
		if (header !== undefined && this.poolAllocations) {
			packet = this.matchingLibrary.allocateMatchingPacket(header, data);
			if (!packet) return false;
		}
		this.pendingCallbacks.push({event, mac, data, packet, completeAfter});
		if (!thread.inCallback) thread.resume();
		return true;
	}

	private notify(event: Event, frommac: Uint8Array, data: Uint8Array) {
		const address = mac2string(frommac);

		switch (event) {
			case Event.InternalPing:
				if (this.members.has(address)) this.refreshMember(address, frommac);
				return;
			case Event.InternalRoster:
				this.receiveRoster(address, data);
				return;
			case Event.Hello:
				if (this.mode === Mode.Host || this.state !== State.START) return;
				if (this.rememberPeer(address)) this.queueCallback(event, frommac, data, HELLO_HEADER_SIZE);
				return;
			case Event.Join:
				if (this.mode === Mode.Client) return;
				if (this.members.has(address) || this.hasIncomingRequest(address) ||
					(this.joinMac === address && this.state === State.JOIN_WAIT_COMPLETE)) return;
				if (this.mode === Mode.Host && !this.hasRoom) return;
				if (!this.rememberPeer(address)) return;
				if (!this.queueCallback(event, frommac, data, MATCHING_OPTION_HEADER_SIZE)) return;
				if (this.mode === Mode.Host) {
					(this.hostRequests ??= new Set()).add(address);
					return;
				}
				this.releaseSelection();
				this.state = State.JOIN_RECEIVED;
				this.joinMac = address;
				return;
			case Event.Accept:
				if (this.establishedByAccept === address && this.members.has(address)) {
					this.sendMessage(Event.Complete, frommac, null);
					return;
				}
				if (this.state !== State.JOIN_REQUESTED || this.joinMac !== address) return;
				if (!this.queueCallback(event, frommac, data, MATCHING_OPTION_HEADER_SIZE, true)) return;
				this.releaseSelection();
				this.establishedByAccept = address;
				this.establishMember(address, frommac);
				this.sendMessage(Event.Complete, frommac, null);
				return;
			case Event.Complete:
				if (this.joinMac !== address) return;
				if (this.state === State.COMPLETED && this.establishedByAccept !== address && this.members.has(address)) {
					this.sendMessage(Event.Complete, frommac, null);
					return;
				}
				if (this.state !== State.JOIN_WAIT_COMPLETE) return;
				if (!this.queueCallback(event, frommac, data, this.mode !== Mode.Client ? MATCHING_OPTION_HEADER_SIZE : undefined)) return;
				this.releaseSelection();
				this.establishMember(address, frommac);
				if (this.mode !== Mode.Client) this.sendMessage(Event.Complete, frommac, null);
				return;
			case Event.Data: {
				if (!this.isConnected(address) || data.length <= MATCHING_DATA_SEQUENCE_SIZE ||
					data.length + MATCHING_OPCODE_SIZE > this.bufSize) return;
				const id = new DataView(data.buffer, data.byteOffset, MATCHING_DATA_SEQUENCE_SIZE).getUint32(0, true);
				const previous = this.receivedData?.get(address);
				// Sequence numbers wrap at 32 bits. A retry of an accepted packet only needs an ACK.
				if (previous === undefined || ((id - previous) | 0) > 0) {
					if (!this.queueCallback(event, frommac, data.subarray(MATCHING_DATA_SEQUENCE_SIZE), MATCHING_OPTION_HEADER_SIZE)) return;
					(this.receivedData ??= new Map()).set(address, id);
				}
				const ack = data.slice(0, MATCHING_DATA_SEQUENCE_SIZE);
				this.queueTransmission({event: Event.DataConfirm, mac: frommac, length: ack.length, buffer: ack});
				return;
			}
			case Event.DataConfirm:
				if (data.length !== MATCHING_DATA_SEQUENCE_SIZE ||
					this.sending.get(address)?.id !== new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true)) return;
				this.finishData(address);
				data = new Uint8Array(0);
				break;
			case Event.Reject:
			case Event.Cancel:
			case Event.Disconnect:
			case Event.Left:
				if (!this.knows(frommac)) return;
				if (event === Event.Reject && (address !== this.joinMac || this.state !== State.JOIN_REQUESTED)) return;
				if (event === Event.Cancel && !this.hasIncomingRequest(address) &&
					(address !== this.joinMac || this.state !== State.JOIN_WAIT_COMPLETE)) return;
				if (event === Event.Left && !this.members.has(address)) return;
				const header = event === Event.Disconnect ? undefined : MATCHING_OPTION_HEADER_SIZE;
				if (!this.queueCallback(event, frommac, data, header)) return;
				this.leavePeer(address);
				return;
		}

		this.queueCallback(event, frommac, data);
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
	InternalPing = 100,
	InternalRoster = 101,
}

export const enum Mode {
	Host = 1,
	Client = 2,
	Ptp = 3,
}

registerStateTypes('hle.adhoc', {Matching});
