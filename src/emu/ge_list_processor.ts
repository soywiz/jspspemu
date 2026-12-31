import {DummyPspDisplay, type DisplayFrameBuffer} from '../core/display';
import {PspGpu, PspGpuCallback, type PspGpuList} from '../core/gpu/gpu_core';
import {GpuOpCodes as Op} from '../core/gpu/gpu_opcodes';
import {GpuState, SyncType} from '../core/gpu/gpu_state';
import type {GpuStats} from '../core/gpu/gpu_stats';
import type {OptimizedBatch, OptimizedDrawBuffer} from '../core/gpu/gpu_vertex';
import {InterruptHandler, InterruptManager} from '../core/interrupt';
import {Memory, type VramRange} from '../core/memory';
import {Stream} from '../global/stream';
import {Microtask, PromiseFast} from '../global/utils';
import {gePageSize, type GeCommand, type GeCommandRequest, type GeInterrupt, type GeListMailbox, type GeListReply,
    type GeListRequest, type GeListWait, type GeVramChanges} from './ge_list_protocol';

class GeWorkerInterrupts extends InterruptManager {
    readonly details = new WeakMap<InterruptHandler, GeInterrupt>();
    private pending?: {sequence: number; handler: InterruptHandler};
    private sequence = 0;

    constructor(readonly mailbox: GeListMailbox, private reply: (message: GeListReply) => void) { super(); }

    override isInTransit(handler: InterruptHandler) {
        return this.pending?.handler === handler && this.mailbox.isInterruptPending(this.pending.sequence);
    }

    execute() {
        if (this.pending || !this.enabled) return;
        while (this.queue.length) {
            const handler = this.queue.shift()!;
            if (!handler.enabled) continue;
            handler.onEnter?.();
            const interrupt = this.details.get(handler);
            if (handler.address && interrupt) {
                const sequence = ++this.sequence;
                this.pending = {sequence, handler};
                this.mailbox.publishInterrupt(sequence, interrupt);
                this.reply({kind: 'interrupt', sequence});
                return;
            }
            handler.onExit?.();
        }
    }

    finish(sequence: number) {
        const pending = this.pending;
        if (!pending || pending.sequence !== sequence) return;
        this.pending = undefined;
        pending.handler.onExit?.();
        this.execute();
    }
}

class WorkerGpu extends PspGpu {
    readonly workerCallbacks = new Map<number, PspGpuCallback>();
    private stallList?: number;
    private stallSequence = 0;
    private decodingStallList?: PspGpuList;
    private drawingStallList?: PspGpuList;
    private readonly stallWrites: VramRange[] = [];

    constructor(memory: Memory, display: DummyPspDisplay, private workerInterrupts: GeWorkerInterrupts, stats: GpuStats) {
        super(memory, display, workerInterrupts, stats);
    }

    protected getCallback(id: number) { return this.workerCallbacks.get(id); }

    advanceWithStallOffer(id: number, sequence: number) {
        this.stallList = id;
        this.stallSequence = sequence;
        try {
            this.advanceLists();
        } finally {
            this.stallList = undefined;
        }
    }

    beginDecodingStall(list: PspGpuList) {
        this.decodingStallList = list;
        this.workerInterrupts.mailbox.beginDecodingStall(list.stall4 << 2);
    }

    private closeDecodingStall(poll = false) {
        const list = this.decodingStallList;
        if (!list) return false;
        this.decodingStallList = undefined;
        const address = this.workerInterrupts.mailbox.endDecodingStall(poll ? list.stall4 : 0);
        if (address >>> 2 === list.stall4) return false;
        list.updateStall(address);
        return true;
    }

    advanceWithDecodingStall(list: PspGpuList, until: number) {
        try {
            for (;;) {
                this.advanceLists();
                const canContinue = this.currentList === list && !this.renderPending &&
                    !this.workerInterrupts.mailbox.enqueuePending && performance.now() < until;
                if (!this.closeDecodingStall(canContinue && list.isStalled) || !canContinue || !list.hasMoreInstructions) return;
                this.beginDecodingStall(list);
            }
        } finally {
            this.closeDecodingStall();
        }
    }

    override beforeListEnd(list: PspGpuList) {
        // Close before END can publish a callback or move on to another list.
        if (this.decodingStallList === list) this.closeDecodingStall();
    }

    override renderBarrier(list: PspGpuList) {
        const mailbox = this.workerInterrupts.mailbox;
        if (this.decodingStallList === list) {
            this.closeDecodingStall();
            mailbox.openDrawingStall(list.stall4 << 2);
        } else if (this.stallList !== list.id || !mailbox.beginDrawingStall(this.stallSequence, list.stall4 << 2)) {
            return this.finishRenderTargetWrites();
        }
        this.drawingStallList = list;
        let pending = false;
        try {
            pending = this.finishRenderTargetWrites();
            return pending;
        } finally {
            if (!pending) {
                this.closeDrawingStall();
                if (!this.renderPending) this.flushStallWrites();
            }
        }
    }

    get drawingStallOpen() { return this.drawingStallList !== undefined; }

    closeDrawingStall() {
        const list = this.drawingStallList;
        if (!list) return;
        this.drawingStallList = undefined;
        list.updateStall(this.workerInterrupts.mailbox.endDrawingStall(this.stallWrites));
    }

    // Let the active draw finish using its targets before applying CPU
    // overwrites, unless a subsequent ordered request needs them first.
    flushStallWrites() {
        if (!this.stallWrites.length) return;
        this.memory.invalidateVramRanges(this.stallWrites);
        this.stallWrites.length = 0;
    }

    makeInterrupt(id: number, token: number, pc: number, finish: boolean, onEnter?: () => void) {
        const handler = super.makeInterrupt(id, token, pc, finish, onEnter);
        this.workerInterrupts.details.set(handler, {id, token, pc, finish});
        return handler;
    }
}

export class GeListProcessor {
    private readonly display = new DummyPspDisplay();
    private readonly interrupts: GeWorkerInterrupts;
    private readonly drawWaits = new Set<number>();
    private snapshot?: {sequence: number; timer: ReturnType<typeof setTimeout>};
    private resumeStart?: number;
    private pendingRead?: Promise<void>;
    private closed = false;
    private readonly vramPages: Uint8Array;
    private commandBuffer = new Uint32Array(0);
    readonly gpu: WorkerGpu;

    constructor(private memory: Memory, stats: GpuStats, private mailbox: GeListMailbox,
                private reply: (message: GeListReply) => void,
                private draw: (buffer: OptimizedDrawBuffer, batches: OptimizedBatch[]) => Promise<void>,
                private present: (frame: DisplayFrameBuffer) => void,
                private readonly webKit = false,
                private readonly takeTailEnqueue?: (translation: number) => GeCommandRequest | undefined) {
        this.interrupts = new GeWorkerInterrupts(mailbox, reply);
        this.gpu = new WorkerGpu(memory, this.display, this.interrupts, stats);
        this.vramPages = new Uint8Array(mailbox.pendingVram.length);
        this.gpu.register();
        this.gpu.onDrawBatches.add((buffer, batches) => {
            void this.draw(buffer, batches)
                .catch(error => this.reportError(error)).finally(async () => {
                    // Finish the CPU read before the next list can reuse the destination.
                    if (this.pendingRead) await this.pendingRead;
                    if (this.closed) return;
                    // Consume forward updates before the GE can fetch commands again.
                    this.gpu.closeDrawingStall();
                    this.gpu.flushStallWrites();
                    this.memory.publishRasterizedVramWrites();
                    this.publishPendingVram();
                    this.resumeAfterDraw(this.acceptEnqueueAfterDraw());
                    this.checkAfterDecode();
                });
        });
    }

    private acceptEnqueueAfterDraw() {
        if (!this.takeTailEnqueue || !this.mailbox.enqueuePending || !this.gpu.currentList?.canReuseCommandBuffer) return false;
        const request = this.takeTailEnqueue(this.memory.vramTranslation);
        if (!request) return false;
        // Draw encoding and VRAM publication have completed. The old list
        // still owns the runner until sync() releases its FINISH callback.
        void this.handle(request);
        return true;
    }

    private resumeAfterDraw(enqueueServiced = false) {
        // Continue across render barriers on the GE worker before servicing
        // queued CPU stores. FINISH can then release the old target without
        // downloading it. Yield to port traffic on long chains of submissions.
        const now = performance.now();
        this.resumeStart ??= now;
        // A CPU waiting for a list ID cannot run any other guest thread.
        // Give that port message a turn without waiting out the whole chain.
        if ((!enqueueServiced && this.mailbox.enqueuePending) || now - this.resumeStart >= 8) {
            this.resumeStart = undefined;
            this.gpu.sync();
            return;
        }
        Microtask.queueExecuteNow(() => this.gpu.sync());
        if (!this.gpu.renderPending) this.resumeStart = undefined;
    }

    close() {
        this.closed = true;
        if (this.snapshot) {
            clearTimeout(this.snapshot.timer);
            this.snapshot = undefined;
        }
        this.gpu.closeDrawingStall();
        this.gpu.flushStallWrites();
        this.gpu.unregister();
        this.mailbox.clearInterrupt();
    }

    async handle(request: GeListRequest) {
        try {
            // A port request ends the CPU's shared updates for the current list.
            this.gpu.closeDrawingStall();
            this.gpu.flushStallWrites();
            switch (request.kind) {
                case 'command':
                    this.updateVram(request.vram);
                    if (request.command.kind === 'accessVram' && !request.command.writing &&
                        (request.command.size === 2 || this.gpu.renderPending || this.gpu.canDeferVramStores)) {
                        const {start, size, rows} = request.command;
                        const ready = this.memory.prepareVramRead(start, size, rows);
                        if (ready) {
                            this.pendingRead = ready;
                            try { await ready; }
                            finally { this.pendingRead = undefined; }
                        }
                    }
                    if (request.command.kind === 'stall') {
                        this.updateStalls(request.sequence, request.command.id, request.command.address);
                    } else {
                        const result = this.command(request.command);
                        this.mailbox.publish(request.sequence, result);
                        // WebKit can delay the posted list-runner task by a refresh or more.
                        // Release the CPU before advancing the newly acknowledged list.
                        if (this.webKit && request.command.kind === 'enqueue' && !request.command.head &&
                            this.gpu.currentList?.id === result) {
                            try { this.gpu.advanceLists(); }
                            catch (error) { this.reportError(error); }
                        }
                    }
                    break;
                case 'wait':
                    this.updateVram(request.vram);
                    this.wait(request.sequence, request.wait);
                    break;
                case 'flushVram':
                    this.updateVram(request.vram);
                    this.memory.flushVramWrites();
                    this.publishPendingVram();
                    this.reply({kind: 'vramFlushed', sequence: request.sequence});
                    break;
                case 'callback': {
                    const {id, signalFunction, signalArgument, finishFunction, finishArgument} = request.callback;
                    this.gpu.workerCallbacks.set(id, new PspGpuCallback(null, signalFunction, signalArgument, finishFunction, finishArgument));
                    break;
                }
                case 'uncallback': this.gpu.workerCallbacks.delete(request.id); break;
                case 'interruptDone':
                    this.updateVram(request.vram);
                    this.interrupts.finish(request.sequence);
                    this.checkAfterDecode();
                    break;
                case 'vblank':
                    this.updateVram(request.vram);
                    this.display.setFrameBuffer(request.frame, false);
                    this.display.vblank.dispatch(++this.display.vblankCount);
                    // A vblank can land between render passes of the same
                    // draw sync. Keep the last complete image on screen.
                    // A list waiting for guest work has left drawWaits.
                    if (!this.drawWaits.size || this.gpu.isIdle) this.present(request.frame);
                    break;
                case 'finishWrites':
                    this.updateVram(request.vram);
                    this.gpu.finishRenderTargetWrites();
                    // IMMEDIATE flips can be replaced before the next vblank.
                    // Never scan out partial draws or synthesize a PSP interrupt.
                    if (request.immediate && this.gpu.isIdle) this.present(request.immediate);
                    break;
                case 'snapshot':
                    this.requestSnapshot(request.sequence);
                    break;
                case 'restore':
                    this.gpu.restoreIdleState(request.state);
                    this.reply({kind: 'restored', sequence: request.sequence});
                    break;
            }
        } catch (error) {
            if (request.kind === 'command') this.mailbox.publish(request.sequence, 0, true);
            this.reportError(error);
        }
    }

    private updateStalls(sequence: number, id: number, address: number) {
        // Accept the next update while decoding this one. Return to the port
        // regularly for callbacks and leave render barriers to the event loop.
        const until = performance.now() + 1;
        try {
            for (;;) {
                const status = this.gpu.updateStallAddr(id, address, true);
                if (status !== 0 || !address || this.gpu.renderPending || performance.now() >= until) {
                    this.mailbox.publish(sequence, status);
                    return;
                }
                const list = this.gpu.currentList;
                if (this.webKit && list?.id === id && list.stall4 && list.hasMoreInstructions) {
                    // Forward updates in this window only change the stall register.
                    this.gpu.beginDecodingStall(list);
                    this.mailbox.publish(sequence, status);
                    this.gpu.advanceWithDecodingStall(list, until);
                    return;
                }
                this.mailbox.offerStall(sequence + 1);
                this.mailbox.publish(sequence, status);
                this.gpu.advanceWithStallOffer(id, sequence + 1);
                if (this.gpu.drawingStallOpen) return;
                address = this.mailbox.takeStall(!this.gpu.renderPending);
                if (address < 0) return;
                sequence++;
            }
        } catch (error) {
            this.gpu.closeDrawingStall();
            // An error while decoding may have raced a second CPU request.
            if (this.mailbox.takeStall() >= 0) sequence++;
            this.mailbox.publish(sequence, 0, true);
            this.reportError(error);
        }
    }

    private reportError(error: unknown) {
        this.reply({kind: 'error', message: error instanceof Error ? error.message : String(error)});
    }

    private checkAfterDecode() {
        if (this.drawWaits.size) Microtask.queue(() => this.checkGuestProgress());
        if (this.snapshot) Microtask.queue(() => {
            if (this.gpu.isIdle || this.gpu.requiresGuestProgress) this.finishSnapshot();
        });
    }

    private requestSnapshot(sequence: number) {
        if (this.gpu.isIdle || this.gpu.requiresGuestProgress || this.snapshot) {
            this.reply({kind: 'snapshot', sequence, state: this.gpu.captureIdleState()});
            return;
        }
        // Keep guest dispatch paused while queued draws and FINISH callbacks
        // drain. Resuming on each busy reply can refill the queue forever.
        // A masked interrupt may need guest code, so bound the pause too.
        this.snapshot = {sequence, timer: setTimeout(() => this.finishSnapshot(), 100)};
    }

    private finishSnapshot() {
        if (!this.snapshot) return;
        const {sequence, timer} = this.snapshot;
        this.snapshot = undefined;
        clearTimeout(timer);
        this.reply({kind: 'snapshot', sequence, state: this.gpu.captureIdleState()});
    }

    private checkGuestProgress() {
        if (!this.gpu.requiresGuestProgress) return;
        for (const sequence of this.drawWaits) this.reply({kind: 'waitNeedsGuest', sequence});
        this.drawWaits.clear();
    }

    private updateVram({translation, writes}: GeVramChanges) {
        this.memory.setEdramTranslation(translation);
        this.memory.invalidateVramRanges(writes);
    }

    private publishPendingVram() {
        this.memory.pendingVramPages(this.vramPages, gePageSize);
        const shared = this.mailbox.pendingVram;
        for (let page = 0; page < shared.length; page++) {
            const pending = this.vramPages[page];
            if (Atomics.load(shared, page) !== pending) Atomics.store(shared, page, pending);
        }
    }

    private stream(bytes: number) {
        if (!bytes) return null;
        const data = this.mailbox.data;
        return new Stream(new DataView(data.buffer, data.byteOffset, bytes));
    }

    // Capture a complete, runnable RAM list before acknowledging its submission.
    // Queued or stalled lists can still be under construction. Only the front
    // list can borrow this buffer, and a break releases it before a head insert.
    private prefetchCommands(list: PspGpuList) {
        const start = list.start4 << 2;
        const bytes = Math.min(512 * 1024, Memory.MAIN_OFFSET + this.memory.mainRamSize - start);
        if (start < Memory.MAIN_OFFSET || bytes < 8) return;
        const source = this.memory.readGeBytes(start, bytes);
        const words = new Uint32Array(source.buffer, source.byteOffset, source.byteLength >>> 2);
        for (let i = 1; i < words.length; i++) {
            if (words[i] >>> 24 !== Op.END || words[i - 1] >>> 24 !== Op.FINISH) continue;
            const count = i + 1;
            if (this.commandBuffer.length < count) this.commandBuffer = new Uint32Array(2 ** Math.ceil(Math.log2(count)));
            const submitted = this.commandBuffer.subarray(0, count);
            submitted.set(words.subarray(0, count));
            list.setSubmittedWords(submitted);
            return;
        }
    }

    private command(command: Exclude<GeCommand, {kind: 'stall'}>) {
        const gpu = this.gpu;
        switch (command.kind) {
            case 'enqueue': {
                const id = gpu.listEnqueue(command.start, command.stall, command.callback, this.stream(command.bytes),
                    command.head, command.sdk, true);
                const list = gpu.currentList;
                if (!command.head && !command.stall && list?.id === id && gpu.drawBuffer.renderer?.fastTextureScale) {
                    this.prefetchCommands(list);
                }
                return id;
            }
            case 'currentStall': return gpu.updateCurrentStallAddr(command.address);
            case 'listStatus': return gpu.listSync(command.id, command.mode, command.waitError) as number;
            case 'drawPeek': return gpu.drawSync(SyncType.Peek) as number;
            case 'break': return gpu.breakLists(command.mode);
            case 'continue': return gpu.continueList(command.sdk);
            case 'dequeue': return gpu.dequeueList(command.id);
            case 'saveContext': return gpu.saveContext(this.stream(command.bytes));
            case 'restoreContext': return gpu.restoreContext(this.stream(command.bytes));
            case 'stack': return gpu.getStack(command.index, this.stream(command.bytes));
            case 'registers':
                new Uint32Array(this.mailbox.data.buffer, this.mailbox.data.byteOffset, GpuState.contextSize / 4).set(gpu.state.data);
                return 0;
            case 'accessVram':
                // Do not race an active list reading shared VRAM. Partial
                // overwrites are reconciled before the next read or enqueue.
                if (command.writing && gpu.canDeferVramStores) return 1;
                this.memory.readVramRange(command.start, command.size, command.rows);
                this.publishPendingVram();
                // While no list can run, the CPU may also convert these bytes
                // in place. Its next message invalidates the run before GE work.
                return gpu.canDeferVramStores ? this.memory.readableVramEnd(command.start) : 0;
        }
    }

    private wait(sequence: number, request: GeListWait) {
        const result = request.kind === 'drawSync' ? this.gpu.drawSync(request.mode) :
            this.gpu.listSync(request.id, request.mode, request.waitError);
        if (request.kind === 'drawSync' && typeof result !== 'number') this.drawWaits.add(sequence);
        const done = (value: number | Error) => {
            this.drawWaits.delete(sequence);
            if (typeof value === 'number') this.reply({kind: 'waitDone', sequence, result: value});
            else this.reportError(value);
        };
        if (typeof result === 'number') done(result);
        else if (result instanceof PromiseFast) result.thenFast(done, error => this.reportError(error));
        // The GE clears list completion signals and retires draw signals after one dispatch.
        // Removing a listener during dispatch would skip the next thread waiting on the same list.
        else result.add(done);
        this.checkGuestProgress();
    }
}
