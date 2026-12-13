export const enum KernelObjectType {
    Thread = 1,
    Semaphore,
    EventFlag,
    Mailbox,
    VariablePool,
    FixedPool,
    MessagePipe,
    Callback,
    ThreadEventHandler,
    Alarm,
    VTimer,
    Mutex,
    LwMutex,
    TlsPool,
    SleepingThread = 64,
    DelayingThread,
    SuspendedThread,
    DormantThread,
    MemoryBlock = 0x1000,
    Module,
}

export class KernelObjects {
    private nextId = 0x100;
    private readonly types = new Map<number, KernelObjectType>();

    allocate(type: KernelObjectType, tlsSlot?: number) {
        if (tlsSlot !== undefined) {
            // sceKernelGetTlsAddr uses bits 3 through 6 to find the slot.
            this.nextId = Math.ceil(this.nextId / 128) * 128 + tlsSlot * 8;
        }
        const id = this.nextId++;
        this.types.set(id, type);
        return id;
    }

    typeOf(id: number) { return this.types.get(id); }
    remove(id: number) { this.types.delete(id); }

    ids(type: KernelObjectType) {
        const ids: number[] = [];
        for (const [id, objectType] of this.types) {
            if (objectType === type) ids.push(id);
        }
        return ids;
    }
}

export class KernelObjectCollection<T> {
    private readonly objects = new Map<number, T>();

    constructor(private registry: KernelObjects, private type: KernelObjectType) { }

    allocate(value: T, tlsSlot?: number) {
        const id = this.registry.allocate(this.type, tlsSlot);
        this.objects.set(id, value);
        return id;
    }

    has(id: number) { return this.objects.has(id); }
    get(id: number) { return this.objects.get(id); }
    entries() { return this.objects.entries(); }
    list() { return Array.from(this.objects.values()); }

    remove(id: number) {
        if (this.objects.delete(id)) this.registry.remove(id);
    }
}
