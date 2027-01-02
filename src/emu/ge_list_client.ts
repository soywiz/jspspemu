import type {DisplayFrameBuffer} from '../core/display';
import type {IdleGeState, PspGpu, PspGpuCallback} from '../core/gpu/gpu_core';
import {SyncType} from '../core/gpu/gpu_state';
import type {BatchesTransfer, DisplayFrameState} from '../core/gpu/gpu_vertex';
import {PspInterrupts} from '../core/interrupt';
import {type DisplayRows, Memory} from '../core/memory';
import {isWebKit} from '../global/browser';
import type {Stream} from '../global/stream';
import {PromiseFast} from '../global/utils';
import {SceKernelErrors} from '../hle/SceKernelErrors';
import type {GeInterface} from './context';
import {gePageSize, type GeCommand, type GeListMailbox, type GeListRequest, type GeListWait,
    type GeRendererMessage, type GeRendererReply, type GeRendererRequest} from './ge_list_protocol';

type GeListPort = Pick<MessagePort, 'onmessage' | 'onmessageerror' | 'postMessage' | 'close'>;
const packedVramRangeThreshold = 32;
const rendererIdleMs = 500;

export class GeListClient implements GeInterface {
    private readonly webKit = isWebKit();
    private lastSent?: number;
    private sequence = 0;
    private portOrder = 0;
    private canOverwriteVram = false;
    private readableStart = 0;
    private readableEnd = 0;
    private work = 0;
    private flushed = 0;
    private vblankSubmission = 0;
    private stallList?: number;
    private stallTranslation = 0;
    private readonly hostWaits = new WeakMap<PromiseFast<number>, PromiseFast<void>>();
    private readonly waiters = new Map<number, {resolve: (value: number) => void; reject: (error: Error) => void; needsGuest?: () => void}>();
    private readonly pendingVblankDraws = new Set<number>();
    private wakeIdleClock?: () => void;
    private readonly snapshots = new Map<number, {resolve: (state: IdleGeState | undefined) => void; reject: (error: Error) => void}>();
    private readonly frames = new Map<number, {resolve: (frame: DisplayFrameState | undefined) => void; reject: (error: Error) => void}>();
    private failure?: Error;
    private snapshotSync?: () => void;

    constructor(private port: GeListPort, private mailbox: GeListMailbox, private gpu: PspGpu, private memory: Memory,
                private onError: (error: Error) => void) {
        port.onmessage = ({data}: MessageEvent<GeRendererReply>) => this.receive(data);
        port.onmessageerror = () => this.fail(new Error('Could not read the GE worker reply.'));
        memory.setVramAccessHandler((start, size, writing, rows) => this.resolveVram(start, size, writing, rows),
            mailbox.pendingVram);
        gpu.interrupts.setExternalSource(() => this.takeInterrupt());
    }

    close() {
        this.gpu.interrupts.setExternalSource();
        this.port.close();
        this.memory.setVramAccessHandler();
        this.abort(new Error('The GE worker connection closed.'));
    }

    private abort(error: Error) {
        this.snapshotSync?.();
        for (const waiter of this.waiters.values()) waiter.reject(error);
        for (const snapshot of this.snapshots.values()) snapshot.reject(error);
        for (const frame of this.frames.values()) frame.reject(error);
        this.waiters.clear();
        this.pendingVblankDraws.clear();
        this.wakeAfterVblankDraw();
        this.snapshots.clear();
        this.frames.clear();
    }

    private fail(error: Error) {
        if (this.failure) return;
        this.failure = error;
        this.abort(error);
        this.onError(error);
    }

    private takeInterrupt(expected?: number) {
        const pending = this.mailbox.takeInterrupt(expected);
        if (!pending) return;
        const {id, token, pc, finish, sequence} = pending;
        const handler = this.gpu.makeInterrupt(id, token, pc, finish);
        handler.onExit = () => this.send({kind: 'interruptDone', sequence, vram: this.vramChanges()});
        return handler;
    }

    private receive(data: GeRendererReply) {
        switch (data.kind) {
            case 'error': this.fail(new Error(data.message)); break;
            case 'waitDone': {
                const waiter = this.waiters.get(data.sequence);
                this.waiters.delete(data.sequence);
                if (waiter && !this.waiters.size) this.snapshotSync?.();
                waiter?.resolve(data.result);
                if (this.pendingVblankDraws.delete(data.sequence)) this.wakeAfterVblankDraw();
                break;
            }
            case 'waitNeedsGuest':
                this.waiters.get(data.sequence)?.needsGuest?.();
                if (this.pendingVblankDraws.delete(data.sequence)) this.wakeAfterVblankDraw();
                break;
            case 'snapshot':
            case 'restored': {
                const snapshot = this.snapshots.get(data.sequence);
                this.snapshots.delete(data.sequence);
                snapshot?.resolve(data.kind === 'snapshot' ? data.state : undefined);
                break;
            }
            case 'displayCaptured':
            case 'displayRestored':
            case 'hostDrawDone':
            case 'vramFlushed':
            case 'listsReset': {
                const frame = this.frames.get(data.sequence);
                this.frames.delete(data.sequence);
                frame?.resolve(data.kind === 'displayCaptured' ? data.frame : undefined);
                break;
            }
            case 'interrupt': {
                const handler = this.takeInterrupt(data.sequence);
                if (handler) this.gpu.interrupts.enqueue(handler);
                break;
            }
        }
    }

    private send(request: GeRendererRequest, transfer: Transferable[] = []) {
        if (this.failure) throw this.failure;
        if (this.webKit) {
            const now = performance.now();
            if (this.lastSent !== undefined && now - this.lastSent >= rendererIdleMs) this.mailbox.wakeRenderer();
            this.lastSent = now;
        }
        this.stallList = undefined;
        this.canOverwriteVram = false;
        this.readableEnd = 0;
        if (this.webKit && request.kind === 'command' && this.mailbox.trySendCommand(request, this.portOrder)) return;
        if ('vram' in request && Array.isArray(request.vram.writes) && request.vram.writes.length >= packedVramRangeThreshold) {
            const ranges = request.vram.writes;
            const writes = new Uint32Array(ranges.length * 2);
            for (let index = 0; index < ranges.length; index++) {
                const {start, end} = ranges[index];
                writes[index * 2] = start;
                writes[index * 2 + 1] = end;
            }
            request = {...request, vram: {...request.vram, writes}};
            transfer.push(writes.buffer);
        }
        if (this.webKit) this.portOrder = (this.portOrder + 1) | 0;
        const message: GeRendererMessage = this.webKit ? {...request, portOrder: this.portOrder} : request;
        this.port.postMessage(message, transfer);
    }

    private vramChanges() {
        return {translation: this.memory.vramTranslation, writes: this.memory.takeCpuVramWriteRanges()};
    }

    private command(command: GeCommand) {
        const sequence = ++this.sequence;
        const sharedStall = command.kind === 'stall' && !this.failure && this.stallList === command.id &&
            this.stallTranslation === this.memory.vramTranslation;
        // A stall that stays on the mailbox needs a VRAM payload only when
        // there are CPU writes for the GE to observe.
        if (sharedStall && !this.memory.hasPendingCpuVramWrites) {
            if (this.webKit && this.mailbox.tryAdvanceDecodingStall(command.address)) return 0;
            if (this.mailbox.tryStall(sequence, command.address)) {
                // Long spins on WebKit can slow the GE worker that owes the reply.
                return this.mailbox.wait(sequence, true, this.webKit ? 1024 : undefined);
            }
            if (this.mailbox.tryAdvanceStall(command.address)) return 0;
        }
        const vram = this.vramChanges();
        if (sharedStall && vram.writes.length && this.mailbox.tryAdvanceStall(command.address, vram.writes)) return 0;
        this.send({kind: 'command', sequence, command, vram});
        if (command.kind === 'stall') {
            this.stallList = command.id;
            this.stallTranslation = vram.translation;
        }
        return this.mailbox.wait(sequence);
    }

    private resolveVram(start: number, size: number, writing: boolean, rows?: DisplayRows) {
        // After drawing finishes, the CPU owns the bytes it replaces until
        // the next GE request publishes the merged ranges.
        if (this.canOverwriteVram && (writing || (start >= this.readableStart && start + size <= this.readableEnd))) return;
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const pages = this.mailbox.pendingVram;
        const first = Math.max(0, Math.floor((start - base) / gePageSize));
        const last = Math.min(pages.length, Math.ceil((start + size - base) / gePageSize));
        for (let page = first; page < last; page++) {
            if (!Atomics.load(pages, page)) continue;
            if (this.canOverwriteVram && this.memory.cpuVramWritesCover(start, size)) return;
            const result = this.command({kind: 'accessVram', start, size, writing, rows});
            this.canOverwriteVram = result > 0;
            this.readableStart = start;
            this.readableEnd = result;
            return;
        }
    }

    private wait(wait: GeListWait, hostOnly = false, vblankDraw = false) {
        const sequence = ++this.sequence;
        let needsGuest: (() => void) | undefined;
        const guest = hostOnly ? new PromiseFast<void>(resolve => { needsGuest = resolve; }) : undefined;
        const pending = new PromiseFast<number>((resolve, reject) => {
            this.waiters.set(sequence, {resolve, reject, needsGuest});
            if (vblankDraw) this.pendingVblankDraws.add(sequence);
            this.send({kind: 'wait', sequence, wait, vram: this.vramChanges()});
        });
        if (guest) this.hostWaits.set(pending, guest);
        return pending;
    }

    waitForIdleDraw(wake: () => void) {
        // Fast-forward may hold idle timers for this draw. Runnable guest
        // threads still run, and a GE stall releases the clock immediately.
        if (!this.pendingVblankDraws.size) return false;
        this.wakeIdleClock = wake;
        return true;
    }

    private wakeAfterVblankDraw() {
        if (this.pendingVblankDraws.size) return;
        const wake = this.wakeIdleClock;
        this.wakeIdleClock = undefined;
        wake?.();
    }

    private snapshotRequest(request: Extract<GeListRequest, {kind: 'snapshot' | 'restore'}>) {
        return new Promise<IdleGeState | undefined>((resolve, reject) => {
            this.snapshots.set(request.sequence, {resolve, reject});
            this.send(request);
        });
    }

    private frameRequest(request: Extract<GeRendererRequest, {kind: 'hostDraw' | 'restoreDisplay' | 'captureDisplay' | 'resetLists' | 'flushVram'}>,
                         transfer: Transferable[] = [], timeoutMs = 0) {
        return new Promise<DisplayFrameState | undefined>((resolve, reject) => {
            const {sequence} = request;
            const timeout = timeoutMs ? setTimeout(() => {
                this.frames.delete(sequence);
                reject(new Error('The GE worker did not finish writing video memory.'));
            }, timeoutMs) : undefined;
            const fail = (error: Error) => {
                if (timeout !== undefined) clearTimeout(timeout);
                reject(error);
            };
            this.frames.set(sequence, {resolve: frame => {
                if (timeout !== undefined) clearTimeout(timeout);
                resolve(frame);
            }, reject: fail});
            try { this.send(request, transfer); }
            catch (error) {
                this.frames.delete(sequence);
                fail(error as Error);
            }
        });
    }

    private copyInput(stream: Stream | null, length: number) {
        const bytes = Math.min(stream?.available ?? 0, length);
        if (stream && bytes) this.mailbox.data.set(stream.slice().readBytes(bytes));
        return bytes;
    }

    private streamCommand(command: 'saveContext' | 'stack', stream: Stream | null, length: number, index = 0) {
        const bytes = this.copyInput(stream, length);
        const result = command === 'stack' ? this.command({kind: command, bytes, index}) : this.command({kind: command, bytes});
        if (stream && result >= 0) stream.slice().writeBytes(this.mailbox.data.subarray(0, bytes));
        return result;
    }

    setCallback(callback: PspGpuCallback) {
        const id = this.gpu.setCallback(callback);
        if (id !== SceKernelErrors.ERROR_OUT_OF_MEMORY) this.publishCallback(id, callback);
        return id;
    }

    publishCallback(id: number, {signalFunction, signalArgument, finishFunction, finishArgument}: PspGpuCallback) {
        this.send({kind: 'callback', callback: {id, signalFunction, signalArgument, finishFunction, finishArgument}});
    }

    unsetCallback(id: number) {
        const result = this.gpu.unsetCallback(id);
        if (result === 0) this.send({kind: 'uncallback', id});
        return result;
    }

    listEnqueue(start: number, stall: number, callback: number, args: Stream | null, head = false, sdk = 0) {
        const bytes = this.copyInput(args, 16);
        this.mailbox.enqueuePending = true;
        try {
            const id = this.command({kind: 'enqueue', start, stall, callback, head, sdk, bytes});
            if (id >= 0) {
                this.work++;
                if (!head && !stall && this.gpu.interrupts.currentInterrupt === PspInterrupts.PSP_VBLANK_INT) {
                    this.vblankSubmission = this.work;
                }
            }
            return id;
        } finally {
            this.mailbox.enqueuePending = false;
        }
    }

    updateStallAddr(id: number, address: number) {
        const status = this.command({kind: 'stall', id, address});
        if (status === 0) this.work++;
        return status;
    }

    updateCurrentStallAddr(address: number) {
        const status = this.command({kind: 'currentStall', address});
        if (status === 0) this.work++;
        return status;
    }

    dequeueList(id: number) { return this.command({kind: 'dequeue', id}); }
    breakLists(mode: number) { return this.command({kind: 'break', mode}); }
    continueList(sdk: number) {
        const status = this.command({kind: 'continue', sdk});
        if (status === 0) this.work++;
        return status;
    }
    saveContext(stream: Stream | null) { return this.streamCommand('saveContext', stream, this.mailbox.data.length); }
    restoreContext(stream: Stream | null) {
        return this.command({kind: 'restoreContext', bytes: this.copyInput(stream, this.mailbox.data.length)});
    }
    getStack(index: number, stream: Stream | null) { return this.streamCommand('stack', stream, 32, index); }

    get state() {
        this.command({kind: 'registers'});
        return this.gpu.state.writeData(new Uint32Array(this.mailbox.data.buffer, this.mailbox.data.byteOffset, this.gpu.state.data.length));
    }

    listSync(id: number, mode: SyncType, waitError = 0, canYield = false) {
        // Suspend guest dispatch until the ordered GE reply arrives while
        // keeping the WebKit worker responsive to messages.
        if (mode === SyncType.Peek && canYield && this.webKit) {
            return this.wait({kind: 'listSync', id, mode, waitError}, true);
        }
        if (mode !== SyncType.WaitForCompletion || waitError !== 0) {
            return this.command({kind: 'listStatus', id, mode, waitError});
        }
        return this.wait({kind: 'listSync', id, mode, waitError});
    }

    drawSync(mode: SyncType, canYield = false) {
        // WebKit can delay the GE worker while it is compiling graphics
        // pipelines or waiting for their first submission. Pause host dispatch
        // for the reply so a status query can outlast the blocking mailbox wait.
        if (mode === SyncType.Peek) {
            if (canYield && this.webKit) return this.wait({kind: 'drawSync', mode}, true);
            return this.command({kind: 'drawPeek'});
        }
        if (mode !== SyncType.WaitForCompletion) return SceKernelErrors.ERROR_INVALID_MODE;
        const submitted = this.work;
        // A complete list queued by the vblank interrupt can span the next
        // refresh. Suspend the caller until FINISH, but let audio, streaming
        // and the next vblank run while the GE worker draws. For CPU-built
        // lists keep the host pause until the worker reports a real stall.
        const fromVblank = submitted === this.vblankSubmission && submitted === this.flushed + 1;
        const waiting = this.wait({kind: 'drawSync', mode}, !fromVblank, fromVblank);
        waiting.thenFast(value => {
            if (value === 0 && this.work === submitted) this.flushed = submitted;
        });
        return waiting;
    }

    isHostOnlySync(waiting: unknown) { return waiting instanceof PromiseFast && this.hostWaits.has(waiting); }
    whenHostWaitNeedsGuest(waiting: PromiseFast<number>) { return this.hostWaits.get(waiting); }

    vblank(frame: DisplayFrameBuffer) { this.send({kind: 'vblank', frame, vram: this.vramChanges()}); }
    finishRenderTargetWrites(immediate?: DisplayFrameBuffer) {
        if (immediate || this.flushed !== this.work) this.send({kind: 'finishWrites', immediate, vram: this.vramChanges()});
        return false;
    }

    // Saving already pauses guest dispatch. Keep the CPU worker available
    // while the GE drains its graphics queue and publishes resident pixels.
    flushVram() { return this.frameRequest({kind: 'flushVram', sequence: ++this.sequence, vram: this.vramChanges()}, [], 5000); }

    // Let the save retry run in a native promise continuation before the
    // guest scheduler dispatches the thread awakened by the GE reply.
    waitForSnapshotSync() {
        if (!this.waiters.size || this.snapshotSync) return;
        return new Promise<void>(resolve => {
            const wake = () => {
                clearTimeout(timer);
                this.snapshotSync = undefined;
                resolve();
            };
            // A stalled list can need another guest thread. Keep the normal
            // retry and operation timeout available even without a reply.
            const timer = setTimeout(wake, 250);
            this.snapshotSync = wake;
        });
    }

    captureIdleState() { return this.snapshotRequest({kind: 'snapshot', sequence: ++this.sequence}); }
    restoreIdleState(state: IdleGeState) { return this.snapshotRequest({kind: 'restore', sequence: ++this.sequence, state}); }

    drawHostBatches(frame: DisplayFrameBuffer, transfer: BatchesTransfer) {
        return this.frameRequest({kind: 'hostDraw', sequence: ++this.sequence, frame, transfer, vram: this.vramChanges()}, [transfer.buffer]);
    }

    captureDisplay() { return this.frameRequest({kind: 'captureDisplay', sequence: ++this.sequence}); }
    restoreDisplay(frame: DisplayFrameState) { return this.frameRequest({kind: 'restoreDisplay', sequence: ++this.sequence, frame}); }

    async reset(gpu: PspGpu, options: {keepTextures?: boolean; discardVram?: boolean} = {}) {
        this.gpu.interrupts.setExternalSource();
        this.waiters.clear();
        this.pendingVblankDraws.clear();
        this.wakeAfterVblankDraw();
        this.work = this.flushed = this.vblankSubmission = 0;
        await this.frameRequest({kind: 'resetLists', sequence: ++this.sequence, ...options});
        this.gpu = gpu;
        gpu.interrupts.setExternalSource(() => this.takeInterrupt());
    }
}
