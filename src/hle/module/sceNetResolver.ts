import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {formatIPv4} from '../manager/inet_lan';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, STRING, THREAD} from "../utils";
import {parseIPv4} from './sceNetInet';

interface ResolverRequest {
	result?: number;
	promise?: PromiseFast<number>;
	cancel?: () => void;
	offline?: boolean;
}

export class sceNetResolver {
	private initialized = false;
	private nextId = 1;
	private readonly resolvers = new Map<number, ResolverRequest | null>();

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xF3370E61, 150)
	@I32 sceNetResolverInit() {
		if (this.initialized) return Errors.ERROR_ALREADY;
		this.initialized = true;
		this.context.threadManager.clock.advanceMicroseconds(4);
		return 0;
	}

	@nativeFunction(0x6138194A, 150)
	@I32 sceNetResolverTerm() {
		this.initialized = false;
		for (const request of this.resolvers.values()) request?.cancel?.();
		this.resolvers.clear();
		this.nextId = 1;
		this.context.threadManager.clock.advanceMicroseconds(4);
		return 0;
	}

	@nativeFunction(0x244172AF, 150)
	@I32 sceNetResolverCreate(@PTR id: Stream | null, @PTR buffer: Stream | null, @I32 size: number) {
		if (!id || id.available < 4 || !buffer) return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		if (size <= 0 || size > buffer.available) return Errors.ERROR_NET_RESOLVER_INVALID_BUFFER_LENGTH;
		const handle = this.nextId++;
		this.resolvers.set(handle, null);
		id.writeInt32(handle);
		return 0;
	}

	@nativeFunction(0x94523E09, 150)
	@I32 sceNetResolverDelete(@I32 id: number) {
		const request = this.resolvers.get(id);
		if (request === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		request?.cancel?.();
		this.resolvers.delete(id);
		return 0;
	}

	@nativeFunction(0x224C5F44, 150)
	@I32 sceNetResolverStartNtoA(@I32 id: number, @STRING hostname: string | null, @PTR address: Stream | null,
		@I32 timeout: number, @I32 retries: number, @THREAD thread: Thread) {
		return this.startNameLookup(id, hostname, address, false, timeout, retries, thread);
	}

	@nativeFunction(0x14C17EF9, 150)
	@I32 sceNetResolverStartNtoAAsync(@I32 id: number, @STRING hostname: string | null, @PTR address: Stream | null,
		@I32 timeout: number, @I32 retries: number, @THREAD thread: Thread) {
		return this.startNameLookup(id, hostname, address, true, timeout, retries, thread);
	}

	private startNameLookup(id: number, hostname: string | null, address: Stream | null, async: boolean, timeout: number, retries: number, thread: Thread) {
		if (hostname === null || !address || address.available < 4) return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		if (!hostname.length || hostname.length > 255) return Errors.ERROR_NET_RESOLVER_INVALID_HOST_LENGTH;
		return this.startLookup(id, hostname, false, result => {
			const ip = parseIPv4(result, true);
			if (ip === undefined) return Errors.ERROR_NET_RESOLVER_INVALID_HOST;
			address.writeUInt32(ip);
			return 0;
		}, async, timeout, retries, thread);
	}

	@nativeFunction(0x629E2FB7, 150)
	@I32 sceNetResolverStartAtoN(@I32 id: number, @PTR address: Stream | null, @PTR hostname: Stream | null,
		@I32 length: number, @I32 timeout: number, @I32 retries: number, @THREAD thread: Thread) {
		return this.startAddressLookup(id, address, hostname, length, false, timeout, retries, thread);
	}

	@nativeFunction(0xAAC09184, 150)
	@I32 sceNetResolverStartAtoNAsync(@I32 id: number, @PTR address: Stream | null, @PTR hostname: Stream | null,
		@I32 length: number, @I32 timeout: number, @I32 retries: number, @THREAD thread: Thread) {
		return this.startAddressLookup(id, address, hostname, length, true, timeout, retries, thread);
	}

	private startAddressLookup(id: number, address: Stream | null, hostname: Stream | null, length: number,
		async: boolean, timeout: number, retries: number, thread: Thread) {
		if (!address || address.available < 4 || !hostname || length < 0 || length > hostname.available) {
			return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		}
		return this.startLookup(id, formatIPv4(address.slice().readUInt32BE()), true, result => {
			if (result.length >= length) return Errors.ERROR_NET_RESOLVER_INVALID_HOST_LENGTH;
			hostname.writeString(result + '\0');
			return 0;
		}, async, timeout, retries, thread);
	}

	private startLookup(id: number, name: string, reverse: boolean, store: (value: string) => number,
		async: boolean, timeout: number, retries: number, thread: Thread) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (pending) return Errors.ERROR_NET_RESOLVER_BUSY;
		const lan = this.context.netManager.lan;
		if (!lan?.lease) {
			if (!async) return Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
			this.resolvers.set(id, {offline: true, result: Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER});
			return 0;
		}
		if (!reverse && parseIPv4(name, true) !== undefined) {
			const result = store(name);
			if (!async) return result;
			this.resolvers.set(id, {result});
			return 0;
		}
		if (!async && !this.canWait(thread)) return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const request: ResolverRequest = {};
		const clock = thread.manager.clock;
		const wireDeadline = clock.eventMicroseconds + 4200;
		this.resolvers.set(id, request);
		const promise = request.promise = new PromiseFast<number>(resolve => {
			let cancelResponse: (() => void) | undefined;
			const complete = (code: number) => {
				cancelLookup();
				cancelTimer();
				cancelResponse?.();
				request.cancel = undefined;
				request.result = code;
				if (!async) this.resolvers.set(id, null);
				resolve(code);
			};
			const cancelLookup = lan.lookup(name.toLowerCase(), reverse, result => {
				if (result === undefined) complete(Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER);
				else cancelResponse = clock.schedule(Math.max(0, wireDeadline - clock.eventMicroseconds),
					() => complete(result === null ? Errors.ERROR_NET_RESOLVER_INVALID_HOST : store(result)));
			});
			const deadline = Math.min(60, Math.max(1, timeout) * (Math.max(0, retries) + 1)) * 1000000;
			const cancelTimer = clock.schedule(deadline, () => complete(Errors.ERROR_NET_RESOLVER_TIMEOUT));
			request.cancel = () => complete(Errors.ERROR_NET_RESOLVER_STOPPED);
		});
		return async ? 0 : new WaitingThreadInfo('sceNetResolver', request, promise, AcceptCallbacks.NO, Compensate.NO, () => request.cancel?.());
	}

	@nativeFunction(0x12748EB9, 150)
	@I32 sceNetResolverWaitAsync(@I32 id: number, @PTR result: Stream | null, @THREAD thread: Thread) {
		return this.collect(id, result, thread);
	}

	@nativeFunction(0x4EE99358, 150)
	@I32 sceNetResolverPollAsync(@I32 id: number, @PTR result: Stream | null) { return this.collect(id, result); }

	private collect(id: number, result: Stream | null, thread?: Thread) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (!result || result.available < 4) return Errors.ERROR_NET_RESOLVER_INVALID_RESULT;
		if (!pending) return Errors.ERROR_NET_RESOLVER_NO_ASYNC_OP;
		if (pending.result === undefined) {
			if (!thread || !this.canWait(thread)) return Errors.ERROR_NET_RESOLVER_BUSY;
			const completion = pending.promise!.thenFast(code => this.collectResult(id, result, pending, code));
			return new WaitingThreadInfo('sceNetResolver', pending, completion, AcceptCallbacks.NO, Compensate.NO);
		}
		return this.collectResult(id, result, pending, pending.result);
	}

	private collectResult(id: number, output: Stream, request: ResolverRequest, code: number) {
		if (this.resolvers.get(id) !== request) return Errors.ERROR_NET_RESOLVER_NO_ASYNC_OP;
		this.resolvers.set(id, null);
		if (request.offline) return code;
		output.writeInt32(code);
		return 0;
	}

	private canWait(thread: Thread) { return !!thread.state.IC && !thread.state.insideInterrupt && thread.manager.dispatchEnabled; }

	@nativeFunction(0x808F6063, 150)
	@I32 sceNetResolverStop(@I32 id: number) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (!pending) return Errors.ERROR_NET_RESOLVER_ALREADY_STOPPED;
		pending.cancel?.();
		this.resolvers.set(id, null);
		return 0;
	}
}
