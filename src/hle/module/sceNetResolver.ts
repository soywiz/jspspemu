import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, STRING} from "../utils";

export class sceNetResolver {
	private initialized = false;
	private nextId = 1;
	private readonly resolvers = new Map<number, boolean>();

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xF3370E61, 150)
	@I32 sceNetResolverInit() {
		if (this.initialized) return Errors.ERROR_ALREADY;
		this.initialized = true;
		return 0;
	}

	@nativeFunction(0x6138194A, 150)
	@I32 sceNetResolverTerm() {
		this.initialized = false;
		this.resolvers.clear();
		this.nextId = 1;
		return 0;
	}

	@nativeFunction(0x244172AF, 150)
	@I32 sceNetResolverCreate(@PTR id: Stream | null, @PTR buffer: Stream | null, @I32 size: number) {
		if (!id || id.available < 4 || !buffer) return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		if (size <= 0 || size > buffer.available) return Errors.ERROR_NET_RESOLVER_INVALID_BUFFER_LENGTH;
		const handle = this.nextId++;
		this.resolvers.set(handle, false);
		id.writeInt32(handle);
		return 0;
	}

	@nativeFunction(0x94523E09, 150)
	@I32 sceNetResolverDelete(@I32 id: number) {
		return this.resolvers.delete(id) ? 0 : Errors.ERROR_NET_RESOLVER_BAD_ID;
	}

	@nativeFunction(0x224C5F44, 150)
	@I32 sceNetResolverStartNtoA(@I32 id: number, @STRING hostname: string | null, @PTR address: Stream | null,
		@I32 timeout: number, @I32 retries: number) {
		return this.startNameLookup(id, hostname, address, false);
	}

	@nativeFunction(0x14C17EF9, 150)
	@I32 sceNetResolverStartNtoAAsync(@I32 id: number, @STRING hostname: string | null, @PTR address: Stream | null,
		@I32 timeout: number, @I32 retries: number) {
		return this.startNameLookup(id, hostname, address, true);
	}

	private startNameLookup(id: number, hostname: string | null, address: Stream | null, async: boolean) {
		if (hostname === null || !address || address.available < 4) return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		if (!hostname.length || hostname.length > 255) return Errors.ERROR_NET_RESOLVER_INVALID_HOST_LENGTH;
		return this.startLookup(id, async);
	}

	@nativeFunction(0x629E2FB7, 150)
	@I32 sceNetResolverStartAtoN(@I32 id: number, @PTR address: Stream | null, @PTR hostname: Stream | null,
		@I32 length: number, @I32 timeout: number, @I32 retries: number) {
		return this.startAddressLookup(id, address, hostname, length, false);
	}

	@nativeFunction(0xAAC09184, 150)
	@I32 sceNetResolverStartAtoNAsync(@I32 id: number, @PTR address: Stream | null, @PTR hostname: Stream | null,
		@I32 length: number, @I32 timeout: number, @I32 retries: number) {
		return this.startAddressLookup(id, address, hostname, length, true);
	}

	private startAddressLookup(id: number, address: Stream | null, hostname: Stream | null, length: number, async: boolean) {
		if (!address || address.available < 4 || !hostname || length < 0 || length > hostname.available) {
			return Errors.ERROR_NET_RESOLVER_INVALID_ARGUMENT;
		}
		return this.startLookup(id, async);
	}

	private startLookup(id: number, async: boolean) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (pending) return Errors.ERROR_NET_RESOLVER_BUSY;
		// A synchronous request observes the missing infrastructure DNS immediately.
		// Asynchronous requests expose that same result through their completion API.
		if (!async) return Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
		this.resolvers.set(id, true);
		return 0;
	}

	@nativeFunction(0x12748EB9, 150)
	@I32 sceNetResolverWaitAsync(@I32 id: number, @PTR result: Stream | null) { return this.collect(id, result); }

	@nativeFunction(0x4EE99358, 150)
	@I32 sceNetResolverPollAsync(@I32 id: number, @PTR result: Stream | null) { return this.collect(id, result); }

	private collect(id: number, result: Stream | null) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (!result || result.available < 4) return Errors.ERROR_NET_RESOLVER_INVALID_RESULT;
		if (!pending) return Errors.ERROR_NET_RESOLVER_NO_ASYNC_OP;
		this.resolvers.set(id, false);
		return Errors.ERROR_NET_RESOLVER_NO_DNS_SERVER;
	}

	@nativeFunction(0x808F6063, 150)
	@I32 sceNetResolverStop(@I32 id: number) {
		const pending = this.resolvers.get(id);
		if (pending === undefined) return Errors.ERROR_NET_RESOLVER_BAD_ID;
		if (!pending) return Errors.ERROR_NET_RESOLVER_ALREADY_STOPPED;
		this.resolvers.set(id, false);
		return 0;
	}
}
