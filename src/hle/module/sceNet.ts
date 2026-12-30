import {Memory} from "../../core/memory";
import {mac2string} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {memoryBlockAlignment, MemoryPartition, OutOfMemoryError} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {FBYTES, I32, nativeFunction, PTR, THREAD, U32, VOID} from "../utils";
import {sceNetAdhoc} from './sceNetAdhoc';
import {sceNetAdhocDiscover} from './sceNetAdhocDiscover';
import {sceNetAdhocMatching} from './sceNetAdhocMatching';
import {ThreadManForUser as ThreadManForUserSema} from './threadman/ThreadManForUser_sema';
import {ThreadManForUser as ThreadManForUserVpl} from './threadman/ThreadManForUser_vpl';

const poolHeaderSize = 0x20;
const poolBlockAlignment = 8;
const interfaceAllocation = 'sceNetMallocInternal';
// An mbuf chains payload fragments at +0 and separately links queued packets at +4.
const messageDataOffset = 8;
const messageLengthOffset = 12;
const messageHeaderSize = 16;
const messageTypeOffset = 18;
const messageInterfaceOffset = 20;
const messageTotalLengthOffset = 24;
const messageHasPacketHeader = 2;
const messageBroadcast = 0x100;
const messageMulticast = 0x200;
const transmitHeadOffset = 24;
const transmitTailOffset = 28;
const transmitCountOffset = 32;
const receiveEventBit = 4;
const transmitEventBit = 8;

interface MessageFragment {
    address: number;
    data: number;
    length: number;
}

export class sceNet {
	private poolSize = 0;
	private pool?: MemoryPartition;
	private poolArena?: MemoryPartition;
	private peakPoolUsage = 0;
	constructor(private context: EmulatorContext) { }

	get hasMemoryPool() { return this.pool !== undefined; }

	private get poolFreeSize() { return this.poolArena?.getTotalFreeMemory() ?? this.poolSize; }

	allocatePoolMemory(size: number, name: string) {
		const pool = this.pool;
		if (!pool || size <= 0 || size > this.poolFreeSize) return undefined;
		const low = pool.low + poolHeaderSize;
		const arena = this.poolArena ??= new MemoryPartition('sceNet allocations', low, low + this.poolSize, true);
		const aligned = Math.ceil(size / poolBlockAlignment) * poolBlockAlignment;
		try {
			const block = arena.allocateLow(aligned, name, poolBlockAlignment);
			this.peakPoolUsage = Math.max(this.peakPoolUsage ?? 0, this.poolSize - this.poolFreeSize);
			return block;
		} catch (error) {
			if (error instanceof OutOfMemoryError) return undefined;
			throw error;
		}
	}

	findPoolMemory(address: number, name: string) {
		return this.poolArena?.childPartitions.find(block => block.allocated && block.low === address && block.name === name);
	}

	@nativeFunction(0x39AF39A6, 150)
	@I32 sceNetInit(
        @I32 memoryPoolSize: number,
        @I32 calloutprio: number,
        @I32 calloutstack: number,
        @I32 netintrprio: number,
        @I32 netintrstack: number,
        @THREAD thread: Thread
    ) {
		if (memoryPoolSize <= 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
		if (calloutprio < 8 || calloutprio > 0x77 || netintrprio < 8 || netintrprio > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
		const reserved = Math.ceil(memoryPoolSize / memoryBlockAlignment) * memoryBlockAlignment;
		const capacity = Math.max(0, memoryPoolSize - poolHeaderSize);
		const replacingPool = this.poolSize !== capacity || this.pool?.size !== reserved;
		// Reallocation can change the address of every block handed to the driver.
		if (replacingPool && this.poolFreeSize !== this.poolSize) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
		const previous = this.pool;
		if (previous?.size !== reserved && (!previous || !previous.resize(0, reserved - previous.size))) {
			try {
				this.pool = this.context.memoryManager.userPartition.allocateLow(reserved, 'sceNet pool', memoryBlockAlignment);
			} catch (error) {
				if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
				throw error;
			}
			previous?.deallocate();
		}
		if (replacingPool) {
			this.poolArena = undefined;
			this.peakPoolUsage = 0;
		}
		this.poolSize = capacity;
		thread.manager.clock.advanceMicroseconds(305 + this.poolSize / 640);
		return 0;
	}

	@nativeFunction(0x281928A9, 150)
	@I32 sceNetTerm(@THREAD thread: Thread) {
		const modules = this.context.moduleManager;
		const initialized = modules.initializedModules;
		// Games can shut down the parent library without explicitly terminating its ad hoc children.
		sceNetAdhocDiscover.getInitialized(modules)?.terminate();
		if (initialized.includes('sceNetAdhocMatching')) modules.getByName('sceNetAdhocMatching').getInstance(sceNetAdhocMatching)?.terminate();
		if (initialized.includes('sceNetAdhoc')) modules.getByName('sceNetAdhoc').getInstance(sceNetAdhoc)?.terminate();
		this.context.adhocControl?.terminate();
		for (const block of this.poolArena?.childPartitions.slice() ?? []) {
			if (block.allocated) block.deallocate();
		}
		this.poolArena = undefined;
		this.pool?.deallocate();
		this.pool = undefined;
		this.poolSize = 0;
		this.peakPoolUsage = 0;
		thread.manager.clock.advanceMicroseconds(240);
		return 0;
	}

	@nativeFunction(0x50647530, 150)
	@I32 sceNetFreeThreadinfo(@I32 threadId: number) {
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		this.context.netManager.inet?.freeThreadInfo(thread);
		return 0;
	}

	@nativeFunction(0xAD6844c6, 150)
	@I32 sceNetThreadAbort(@I32 threadId: number) {
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		this.context.netManager.inet?.abortThread(thread);
		return 0;
	}

	/** Convert string to a Mac address **/
	@nativeFunction(0xD27961C9, 150)
	@I32 sceNetEtherStrton(@PTR text: Stream | null, @PTR mac: Stream | null) {
		if (!text || !mac || mac.available < 6) return 0;
		const bytes = text.readBytes(Math.min(text.available, 17));
		let digit = 0;
		// The PSP samples six pairs at fixed offsets, including after embedded
		// NUL bytes. Keep those reads within the mapped guest memory.
		for (let offset = 0; offset < 17; offset += 3) {
			digit = this.macDigit(bytes[offset] ?? 0) * 16 + this.macDigit(bytes[offset + 1] ?? 0);
			mac.writeUInt8(digit);
		}
		return digit;
	}

	private macDigit(byte: number) {
		if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
		const upper = byte & ~0x20;
		if (upper >= 0x41 && upper <= 0x5A) return upper - 0x41 + 10;
		return 0x7F;
	}

	/** Convert Mac address to a string **/
	@nativeFunction(0x89360950, 150)
	@I32 sceNetEtherNtostr(@PTR mac: Stream | null, @PTR output: Stream | null) {
		if (!mac || mac.available < 6 || !output || output.available < 18) return 0;
		const text = mac2string(mac.readBytes(6));
		output.writeStringz(text);
		return text.length;
	}

	/** Retrieve the local Mac address **/
	@nativeFunction(0x0BF0A3AE, 150)
	@I32 sceNetGetLocalEtherAddr(@FBYTES(6) macOut: Uint8Array) {
		if (this.context.netManager.adhocGroup === undefined) return SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE;
		macOut.set(this.context.netManager.mac);
		this.context.threadManager.clock.advanceMicroseconds(1.2);
		return 0;
	}

	@nativeFunction(0xCC393E48, 150)
	@I32 sceNetGetMallocStat(@PTR stat: Stream | null) {
		if (!stat || stat.available < 12) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		stat.writeUInt32(this.poolSize).writeUInt32(this.peakPoolUsage ?? 0).writeUInt32(this.poolFreeSize);
		return 0;
	}
}

export class sceNetIfhandle {
	private dropRate = 0;
	private dropDuration = 0;
	private dropUntil = 0;
	private dropRandom = 0x12345678;

	constructor(private context: EmulatorContext) {
		this.context.netManager?.setPacketDropCheck(() => this.shouldDropPacket());
	}

	@nativeFunction(0xFD8585E1, 150, {disableInsideInterrupt: true})
	@I32 sceNetSetDropRate(@U32 rate: number, @U32 duration: number) {
		this.dropRate = rate;
		this.dropDuration = duration;
		this.dropUntil = 0;
		return 0;
	}

	shouldDropPacket() {
		const rate = this.dropRate ?? 0;
		if (!rate) return false;
		const now = this.context.threadManager.clock.eventMicroseconds;
		if (now < this.dropUntil) return true;
		if (rate < 100) {
			// Keep the simulated loss sequence reproducible across save states.
			this.dropRandom = (Math.imul(this.dropRandom ?? 0x12345678, 1664525) + 1013904223) >>> 0;
			if (this.dropRandom >= rate * (0x100000000 / 100)) return false;
		}
		this.dropUntil = now + (this.dropDuration ?? 0) * 1000;
		return true;
	}

	@nativeFunction(0xC80181A2, 150, {disableInsideInterrupt: true})
	@I32 sceNetGetDropRate(@U32 rate: number, @U32 duration: number) {
		const memory = this.context.memory;
		if ((rate & 3) === 0 && memory.isValidRange(rate, 4)) memory.sw(rate, this.dropRate ?? 0);
		if ((duration & 3) === 0 && memory.isValidRange(duration, 4)) memory.sw(duration, this.dropDuration ?? 0);
		return 0;
	}
}

export class sceNetIfhandle_driver {
    private readonly allocations = new Map<number, MemoryPartition>();
    // Undefined selects the HLE allocator. -1 records that the guest sceNet PRX closed its VPL.
    private interfacePoolId?: number;
    private interfacePoolPeak = 0;
    private interfaceEventFlag = 0;
    private receiveHead = 0;
    private receiveTail = 0;

    constructor(private context: EmulatorContext) { }

    private get net() { return this.context.moduleManager.getByName('sceNet').getInstance(sceNet)!; }

    private get dropControl() {
        return this.context.moduleManager.getByName('sceNetIfhandle').getInstance(sceNetIfhandle)!;
    }

    private get semaphores() {
        return this.context.moduleManager.getByName('ThreadManForUser').getInstance(ThreadManForUserSema)!;
    }

    private get variablePools() {
        return this.context.moduleManager.getByName('ThreadManForUser').getInstance(ThreadManForUserVpl)!;
    }

    private get selectedInterfacePoolId() {
        const id = this.interfacePoolId;
        if (id === -1 && this.context.moduleManager.getInitializedInstance('sceNet', sceNet)?.hasMemoryPool) {
            return undefined;
        }
        return id;
    }

    @nativeFunction(0x0C391E9F, 150)
    @I32 sceNetIfhandleCreatePool(@THREAD thread: Thread, @U32 size: number) {
        const id = this.variablePools.sceKernelCreateVpl('SceNet', 2, 0, size, thread);
        if (id > 0) {
            this.interfacePoolId = id;
            this.interfacePoolPeak = 0;
        }
        return id;
    }

    @nativeFunction(0x29ED84C5, 150)
    @I32 sceNetIfhandleDeletePool(@THREAD thread: Thread) {
        const id = this.interfacePoolId;
        this.interfacePoolId = -1;
        if (id !== undefined && id > 0) this.variablePools.sceKernelDeleteVpl(thread, id);
        return 0;
    }

    @nativeFunction(0x2162EE67, 150)
    @I32 sceNetIfhandlePollSema(@I32 id: number, @I32 count: number) {
        return this.semaphores.sceKernelPollSema(id, count);
    }

    @nativeFunction(0x30602CE9, 150)
    @I32 sceNetIfhandleSignalSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number) {
        return this.semaphores.sceKernelSignalSema(thread, id, count);
    }

    @nativeFunction(0xD5DA7B3C, 150)
    @I32 sceNetIfhandleWaitSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @U32 timeout: number) {
        if (!thread.isKernelMode && timeout >= 0x80000000) return SceKernelErrors.ERROR_NET_INVALID_ARG;
        return this.semaphores.sceKernelWaitSema(thread, id, count, this.context.memory.getPointerStream(timeout));
    }

    @nativeFunction(0x30F69334, 150)
    @I32 sceNetIfhandleInit(@I32 eventFlag: number) {
        this.interfaceEventFlag = eventFlag;
        this.receiveHead = this.receiveTail = 0;
        this.dropControl.sceNetSetDropRate(0, 0);
        return 0;
    }

    @nativeFunction(0xB9096E48, 150)
    @VOID sceNetIfhandleTerm(@THREAD thread: Thread) {
        this.interfaceEventFlag = 0;
        const packets: number[] = [];
        for (let packet = this.sceNetIfhandleIfDequeue(); packet; packet = this.sceNetIfhandleIfDequeue()) {
            packets.push(packet);
        }
        const {preempt} = this.releasePackets(thread, packets);
        if (preempt) thread.rescheduleAfterWake(true);
    }

    private allocationAt(address: number) {
        const physical = address & Memory.MASK;
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        return this.allocations.get(physical) ?? net?.findPoolMemory(physical, interfaceAllocation);
    }

    private releaseAllocation(block: MemoryPartition) {
        this.allocations.delete(block.low);
        block.deallocate();
    }

    private *messageFragments(address: number): Generator<MessageFragment | undefined> {
        const memory = this.context.memory;
        const visited = new Set<number>();
        while (address) {
            const physical = address & Memory.MASK;
            if ((address & 3) || !memory.isValidRange(address, messageHeaderSize) || visited.has(physical)) {
                yield undefined;
                return;
            }
            const length = memory.lw(address + messageLengthOffset);
            if (length < 0) {
                yield undefined;
                return;
            }
            visited.add(physical);
            yield {address, data: memory.lwu(address + messageDataOffset), length};
            address = memory.lwu(address);
        }
    }

    @nativeFunction(0x4C2886CB, 150)
    @I32 sceNetGetMallocStatInternal(@THREAD thread: Thread, @U32 stat: number) {
        const output = this.context.memory.getPointerStream(stat);
        const id = this.selectedInterfacePoolId;
        if (id === undefined) return this.net.sceNetGetMallocStat(output);
        if (!output || output.available < 12 || (!thread.isKernelMode && stat >= 0x80000000)) {
            return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        }
        const pool = this.variablePools.getPool(id);
        if (!pool) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VPOOL;
        output.writeUInt32(pool.capacity).writeUInt32(this.interfacePoolPeak).writeUInt32(pool.freeSize);
        return 0;
    }

    @nativeFunction(0x15CFE3C0, 150)
    @U32 sceNetMallocInternal(@U32 size: number) {
        const id = this.selectedInterfacePoolId;
        if (id !== undefined) {
            const pool = this.variablePools.getPool(id);
            if (!pool) return 0;
            const address = pool.tryAllocate(size);
            if (address === undefined) return 0;
            this.interfacePoolPeak = Math.max(this.interfacePoolPeak, pool.capacity - pool.freeSize);
            return address;
        }
        const net = this.context.moduleManager.getInitializedInstance('sceNet', sceNet);
        if (net?.hasMemoryPool) return net.allocatePoolMemory(size, interfaceAllocation)?.low ?? 0;
        const partition = this.context.memoryManager.userPartition;
        if (!size || size > partition.size) return 0;
        const reserved = Math.ceil(size / memoryBlockAlignment) * memoryBlockAlignment;
        try {
            const block = partition.allocateLow(reserved, interfaceAllocation, memoryBlockAlignment);
            this.allocations.set(block.low, block);
            return block.low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    @nativeFunction(0x76BAD213, 150)
    @I32 sceNetFreeInternal(@THREAD thread: Thread, @U32 address: number) {
        const block = this.allocationAt(address);
        const id = this.selectedInterfacePoolId;
        if (block) this.releaseAllocation(block);
        else if (id !== undefined && address && (thread.isKernelMode || address < 0x80000000)) {
            this.variablePools.sceKernelFreeVpl(thread, id, address & Memory.MASK);
        }
        return 0;
    }

    @nativeFunction(0x9A6261EC, 150)
    @I32 sceNetMCopydata(@U32 message: number, @I32 offset: number, @I32 length: number, @U32 output: number) {
        if (offset < 0 || length < 0) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        if (!output || !length) return 0;
        const memory = this.context.memory;
        if (!memory.isValidRange(output, length)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
        const parts: {address: number; length: number}[] = [];
        let remaining = length;
        // Validate the requested span before writing, including links through empty fragments.
        for (const fragment of this.messageFragments(message)) {
            if (!fragment) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
            if (offset >= fragment.length) {
                offset -= fragment.length;
                continue;
            }
            const count = Math.min(remaining, fragment.length - offset);
            if (!memory.isValidRange(fragment.data, offset + count)) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
            parts.push({address: fragment.data + offset, length: count});
            remaining -= count;
            if (!remaining) break;
            offset = 0;
        }
        if (remaining) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;

        const copied = new Uint8Array(length);
        let position = 0;
        for (const part of parts) {
            copied.set(memory.readBytes(part.address, part.length), position);
            position += part.length;
        }
        memory.writeUint8Array(output, copied);
        return 0;
    }

    @nativeFunction(0xBFF3CEA5, 150)
    @VOID sceNetMAdj(@U32 message: number, @I32 adjustment: number) {
        const memory = this.context.memory;
        if (!adjustment || !memory.isValidRange(message, messageTotalLengthOffset + 4)) return;
        const fragments: MessageFragment[] = [];
        let total = 0;
        for (const fragment of this.messageFragments(message)) {
            if (!fragment || (fragment.length > 0 && !memory.isValidRange(fragment.data, fragment.length))) return;
            fragments.push(fragment);
            total += fragment.length;
        }
        if (total > 0x7fffffff) return;

        const trim = Math.min(Math.abs(adjustment), total);
        const fromHead = adjustment > 0;
        if (!fromHead) fragments.reverse();
        let remaining = trim;
        for (const {address, data, length} of fragments) {
            if (!remaining) break;
            const removed = Math.min(remaining, length);
            memory.sw(address + messageLengthOffset, length - removed);
            // A whole fragment stays linked as an empty buffer.
            if (fromHead && removed < length) memory.sw(address + messageDataOffset, data + removed);
            remaining -= removed;
        }
        if (memory.lhu(message + messageTypeOffset) & messageHasPacketHeader) {
            memory.sw(message + messageTotalLengthOffset, total - trim);
        }
    }

    @nativeFunction(0xF56FAC82, 150)
    @I32 sceNetMFreem(@THREAD thread: Thread, @U32 message: number) {
        const {result, preempt} = this.releasePackets(thread, [message]);
        return preempt ? thread.rescheduleAfterWake(true, result) : result;
    }

    private releasePackets(thread: Thread, packets: readonly number[]) {
        const memory = this.context.memory;
        const id = this.selectedInterfacePoolId;
        const pool = id === undefined ? undefined : this.variablePools.getPool(id);
        let result = 0;
        let freedPoolBuffer = false;
        for (let message of packets) {
            while (message) {
                const block = this.allocationAt(message);
                const address = message & Memory.MASK;
                const size = block?.size ?? pool?.allocationSize(address) ?? 0;
                if (size < messageHeaderSize) {
                    result = SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                    break;
                }
                const next = memory.lwu(message);
                if (block) this.releaseAllocation(block);
                else if (pool?.free(address)) freedPoolBuffer = true;
                else {
                    result = SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
                    break;
                }
                message = next;
            }
        }
        return {result, preempt: pool && freedPoolBuffer ? pool.handoff(thread.priority) : false};
    }

    private signalInterface(thread: Thread | null, bit: number, returnValue = 0) {
        const id = this.interfaceEventFlag;
        if (!(id > 0)) return returnValue;
        const wake = this.context.threadManager.eventFlags.set(id, bit, thread?.priority ?? -Infinity);
        return wake === true && thread ? thread.rescheduleAfterWake(true, returnValue) : returnValue;
    }

    @nativeFunction(0xC28F6FF2, 150)
    @VOID sceNetIfEnqueue(@THREAD thread: Thread, @U32 handle: number, @U32 packet: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 4) ||
            (packet & 3) || !memory.isValidRange(packet, messageInterfaceOffset + 4)) return;
        if (this.dropControl.shouldDropPacket()) {
            this.sceNetMFreem(thread, packet);
            return;
        }
        const data = memory.lwu(packet + messageDataOffset);
        if (!memory.isValidRange(data, 14)) return;
        memory.sw(packet + messageInterfaceOffset, memory.lwu(handle));
        if (memory.lbu(data) & 1) {
            const broadcast = memory.readBytes(data, 6).every(byte => byte === 0xff);
            const flag = broadcast ? messageBroadcast : messageMulticast;
            memory.sh(packet + messageTypeOffset, memory.lhu(packet + messageTypeOffset) | flag);
        }
        const etherType = (memory.lbu(data + 12) << 8) | memory.lbu(data + 13);
        if (etherType === 0x88c8) {
            // This EtherType needs a registered firmware protocol handler.
            this.sceNetMFreem(thread, packet);
            return;
        }
        memory.sw(packet + 4, 0);
        if (this.receiveTail) memory.sw(this.receiveTail + 4, packet);
        else this.receiveHead = packet;
        this.receiveTail = packet;
        this.signalInterface(thread, receiveEventBit);
    }

    @nativeFunction(0xE440A7D8, 150)
    @U32 sceNetIfhandleIfDequeue() {
        const {memory} = this.context;
        const packet = this.receiveHead;
        if (!packet || (packet & 3) || !memory.isValidRange(packet, 8)) {
            this.receiveHead = this.receiveTail = 0;
            return 0;
        }
        this.receiveHead = memory.lwu(packet + 4);
        if (!this.receiveHead) this.receiveTail = 0;
        memory.sw(packet + 4, 0);
        return packet;
    }

    @nativeFunction(0x16246B99, 150)
    @VOID sceNetIfPrepend(@U32 handle: number, @U32 packet: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 36) ||
            (packet & 3) || !memory.isValidRange(packet, 8)) return;
        memory.sw(packet + 4, memory.lwu(handle + transmitHeadOffset));
        if (!memory.lwu(handle + transmitTailOffset)) memory.sw(handle + transmitTailOffset, packet);
        memory.sw(handle + transmitHeadOffset, packet);
        memory.sw(handle + transmitCountOffset, memory.lw(handle + transmitCountOffset) + 1);
    }

    @nativeFunction(0xF94BAF52, 150)
    @VOID sceNetSendIfEvent(@THREAD thread: Thread, @U32 handle: number, @U32 _event: number, @U32 result: number) {
        const {memory} = this.context;
        if ((handle & 3) || !memory.isValidRange(handle, 4)) return;
        const record = memory.lwu(handle);
        if ((record & 3) || !memory.isValidRange(record, 0x110)) return;
        memory.sw(record + 0x10c, result);
        this.semaphores.sceKernelSignalSema(thread, memory.lw(record + 0x100), 1);
    }

    @nativeFunction(0xE2F4F1C9, 150)
    @U32 sceNetIfDequeue(@THREAD thread: Thread, @U32 handle: number) {
        const {memory} = this.context;
        const headAddress = handle + transmitHeadOffset, tailAddress = handle + transmitTailOffset;
        const countAddress = handle + transmitCountOffset;
        if ((handle & 3) || !memory.isValidRange(handle, 36)) return 0;
        const head = memory.lwu(headAddress);
        const count = memory.lw(countAddress);
        if (count <= 0 || !head || (head & 3) || !memory.isValidRange(head, 8)) {
            return this.signalInterface(thread, transmitEventBit);
        }
        const next = memory.lwu(head + 4);
        memory.sw(headAddress, next);
        if (!next) memory.sw(tailAddress, 0);
        memory.sw(countAddress, count - 1);
        memory.sw(head + 4, 0);
        return this.signalInterface(thread, transmitEventBit, head);
    }
}
