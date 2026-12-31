import type {DisplayFrameBuffer} from '../core/display';
import type {IdleGeState} from '../core/gpu/gpu_core';
import {GpuState, type SyncType} from '../core/gpu/gpu_state';
import type {BatchesTransfer, DisplayFrameState} from '../core/gpu/gpu_vertex';
import {type DisplayRows, Memory, type VramRange} from '../core/memory';
import type {AsyncAtomics} from './gpu_worker_protocol';

export interface GeCallback {
    id: number;
    signalFunction: number;
    signalArgument: number;
    finishFunction: number;
    finishArgument: number;
}

export interface GeInterrupt {
    id: number;
    token: number;
    pc: number;
    finish: boolean;
}

export interface GeVramChanges {
    translation: number;
    // Transferred arrays alternate inclusive starts and exclusive ends.
    writes: VramRange[] | Uint32Array;
}

export type GeCommand =
    {kind: 'enqueue'; start: number; stall: number; callback: number; head: boolean; sdk: number; bytes: number} |
    {kind: 'stall'; id: number; address: number} |
    {kind: 'currentStall'; address: number} |
    {kind: 'listStatus'; id: number; mode: SyncType; waitError: number} |
    {kind: 'drawPeek'} |
    {kind: 'break'; mode: number} |
    {kind: 'continue'; sdk: number} |
    {kind: 'dequeue'; id: number} |
    {kind: 'saveContext' | 'restoreContext'; bytes: number} |
    {kind: 'stack'; bytes: number; index: number} |
    {kind: 'registers'} |
    // Reply: 0 requires further checks, 1 permits stores, a VRAM address
    // also permits reads from start up to that exclusive bound.
    {kind: 'accessVram'; start: number; size: number; writing: boolean; rows?: DisplayRows};

export type GeListWait =
    {kind: 'listSync'; id: number; mode: SyncType; waitError: number} |
    {kind: 'drawSync'; mode: SyncType};

export type GeListRequest =
    {kind: 'command'; sequence: number; command: GeCommand; vram: GeVramChanges} |
    {kind: 'wait'; sequence: number; wait: GeListWait; vram: GeVramChanges} |
    {kind: 'flushVram'; sequence: number; vram: GeVramChanges} |
    {kind: 'callback'; callback: GeCallback} |
    {kind: 'uncallback'; id: number} |
    {kind: 'interruptDone'; sequence: number; vram: GeVramChanges} |
    {kind: 'vblank'; frame: DisplayFrameBuffer; vram: GeVramChanges} |
    {kind: 'finishWrites'; immediate?: DisplayFrameBuffer; vram: GeVramChanges} |
    {kind: 'snapshot'; sequence: number} |
    {kind: 'restore'; sequence: number; state: IdleGeState};

export type GeListReply =
    {kind: 'waitDone'; sequence: number; result: number} |
    {kind: 'vramFlushed'; sequence: number} |
    {kind: 'waitNeedsGuest'; sequence: number} |
    {kind: 'interrupt'; sequence: number} |
    {kind: 'snapshot'; sequence: number; state?: IdleGeState} |
    {kind: 'restored'; sequence: number} |
    {kind: 'error'; message: string};

export type GeRendererRequest = GeListRequest |
    {kind: 'hostDraw'; sequence: number; frame: DisplayFrameBuffer; transfer: BatchesTransfer; vram: GeVramChanges} |
    {kind: 'restoreDisplay'; sequence: number; frame: DisplayFrameState} |
    {kind: 'captureDisplay'; sequence: number} |
    {kind: 'resetLists'; sequence: number; keepTextures?: boolean; discardVram?: boolean};

export type GeRendererMessage = GeRendererRequest & {portOrder?: number};

export type GeCommandRequest = Extract<GeListRequest, {kind: 'command'}>;

export type GeRendererReply = GeListReply |
    {kind: 'hostDrawDone' | 'displayRestored' | 'listsReset'; sequence: number} |
    {kind: 'displayCaptured'; sequence: number; frame: DisplayFrameState};

const enum ReplyWord {
    Sequence, Result, Failed, PresentedFrames, DisplayMatches,
    InterruptSequence, CallbackId, Token, Pc, Finish, Stall, CanvasFrames, EnqueuePending, GeneratedFrames, Visibility, Wake, DecodingStall, VBlanks, DisplayFlips, Count,
}
export const gePageSize = Memory.VRAM_PAGE_SIZE;
const pageCount = Memory.EDRAM_SIZE / gePageSize;
const dataOffset = ReplyWord.Count * 4;
const stallWritesOffset = dataOffset + GpuState.contextSize + pageCount * 4;
// In-draw updates use a 26-bit GE word address and a 4-bit range count.
// Bit 30 distinguishes them from a normal byte address + 1 or a negative offer.
const drawingStall = 0x40000000;
const stallWordMask = Memory.MASK >>> 2;
const stallCountShift = 26;
const maxStallWrites = 15;

const enum CommandWord {
    Enabled, Sequence, PreviousPortOrder, Kind, Translation, WriteCount,
    StartOrId, StallAddress, Callback, Head, Sdk, ArgumentBytes, Count,
}
const enum SharedCommand { Enqueue = 1, Stall }
const sharedCommandOffset = stallWritesOffset + maxStallWrites * 8;
const maxSharedWrites = 16;
const sharedCommandWords = CommandWord.Count + maxSharedWrites * 2;

// Only the CPU worker blocks. The GE can keep decoding immediately after it
// has published a synchronous result, before the CPU receives its next task.
export class GeListMailbox {
    static create() {
        return new GeListMailbox(new SharedArrayBuffer(sharedCommandOffset + sharedCommandWords * 4));
    }

    private readonly words = new Int32Array(this.buffer, 0, ReplyWord.Count);
    readonly data = new Uint8Array(this.buffer, dataOffset, GpuState.contextSize);
    private readonly stallWrites = new Int32Array(this.buffer, stallWritesOffset, maxStallWrites * 2);
    private readonly command = new Int32Array(this.buffer, sharedCommandOffset, sharedCommandWords);

    constructor(readonly buffer: SharedArrayBuffer,
                readonly pendingVram = new Int32Array(buffer, dataOffset + GpuState.contextSize, pageCount)) {}

    wakeRenderer() {
        Atomics.add(this.words, ReplyWord.Wake, 1);
        Atomics.notify(this.words, ReplyWord.Wake);
    }

    async listenForRendererWakeups(onWake: () => void) {
        const atomics = Atomics as AsyncAtomics;
        if (!atomics.waitAsync) return;
        let generation = Atomics.load(this.words, ReplyWord.Wake);
        Atomics.store(this.command, CommandWord.Enabled, 1);
        while (true) {
            await atomics.waitAsync(this.words, ReplyWord.Wake, generation, Infinity).value;
            generation = Atomics.load(this.words, ReplyWord.Wake);
            if (Atomics.load(this.command, CommandWord.Sequence)) onWake();
        }
    }

    trySendCommand({command, sequence, vram}: GeCommandRequest, previousPortOrder: number) {
        if (command.kind !== 'enqueue' && command.kind !== 'stall') return false;
        const {writes} = vram;
        const words = this.command;
        if (sequence !== (sequence | 0) || !sequence || !Atomics.load(words, CommandWord.Enabled) || Atomics.load(words, CommandWord.Sequence) ||
            !Array.isArray(writes) || writes.length > maxSharedWrites) return false;

        words[CommandWord.PreviousPortOrder] = previousPortOrder;
        words[CommandWord.Translation] = vram.translation;
        words[CommandWord.WriteCount] = writes.length;
        if (command.kind === 'enqueue') {
            words[CommandWord.Kind] = SharedCommand.Enqueue;
            words[CommandWord.StartOrId] = command.start;
            words[CommandWord.StallAddress] = command.stall;
            words[CommandWord.Callback] = command.callback;
            words[CommandWord.Head] = +command.head;
            words[CommandWord.Sdk] = command.sdk;
            words[CommandWord.ArgumentBytes] = command.bytes;
        } else {
            words[CommandWord.Kind] = SharedCommand.Stall;
            words[CommandWord.StartOrId] = command.id;
            words[CommandWord.StallAddress] = command.address;
        }
        for (let index = 0; index < writes.length; index++) {
            words[CommandWord.Count + index * 2] = writes[index].start;
            words[CommandWord.Count + index * 2 + 1] = writes[index].end;
        }
        // Publish the sequence last. The CPU waits for the reply before sending another command.
        Atomics.store(words, CommandWord.Sequence, sequence);
        this.wakeRenderer();
        return true;
    }

    takeCommand(completedPortOrder: number, tailEnqueueTranslation?: number): GeCommandRequest | undefined {
        const words = this.command;
        const sequence = Atomics.load(words, CommandWord.Sequence);
        if (!sequence || words[CommandWord.PreviousPortOrder] !== completedPortOrder) return;
        // The draw boundary can acknowledge a queued list without changing
        // the stall address, list order, or the renderer's VRAM state.
        if (tailEnqueueTranslation !== undefined && (words[CommandWord.Kind] !== SharedCommand.Enqueue ||
            words[CommandWord.Head] || words[CommandWord.WriteCount] || words[CommandWord.Translation] !== tailEnqueueTranslation)) return;
        const stall = words[CommandWord.StallAddress];
        const startOrId = words[CommandWord.StartOrId];
        const command: GeCommand = words[CommandWord.Kind] === SharedCommand.Enqueue ?
            {kind: 'enqueue', start: startOrId >>> 0, stall: stall >>> 0, callback: words[CommandWord.Callback],
                head: !!words[CommandWord.Head], sdk: words[CommandWord.Sdk] >>> 0, bytes: words[CommandWord.ArgumentBytes]} :
            {kind: 'stall', id: startOrId, address: stall};
        const writes: VramRange[] = [];
        for (let index = 0; index < words[CommandWord.WriteCount]; index++) {
            writes.push({start: words[CommandWord.Count + index * 2], end: words[CommandWord.Count + index * 2 + 1]});
        }
        const vram = {translation: words[CommandWord.Translation], writes};
        Atomics.store(words, CommandWord.Sequence, 0);
        return {kind: 'command', command, sequence, vram};
    }

    // The page is the only writer. Odd generations are hidden. Counting both
    // edges also catches a complete suspension while the CPU is in Atomics.wait.
    setPageHidden(hidden: boolean) {
        const generation = Atomics.load(this.words, ReplyWord.Visibility);
        if ((generation & 1) !== +hidden) Atomics.store(this.words, ReplyWord.Visibility, generation + 1);
    }

    get enqueuePending() { return Atomics.load(this.words, ReplyWord.EnqueuePending) !== 0; }
    set enqueuePending(pending: boolean) { Atomics.store(this.words, ReplyWord.EnqueuePending, +pending); }

    get frames() { return Atomics.load(this.words, ReplyWord.PresentedFrames); }
    // The CPU and GE publish independently. Keep the GE count separate for state capture.
    get presentedFrames() { return this.frames + Atomics.load(this.words, ReplyWord.CanvasFrames); }
    get generatedFrames() { return Atomics.load(this.words, ReplyWord.GeneratedFrames); }
    addCanvasFrame() { Atomics.add(this.words, ReplyWord.CanvasFrames, 1); }
    get displayActivity() {
        return {vblanks: Atomics.load(this.words, ReplyWord.VBlanks), flips: Atomics.load(this.words, ReplyWord.DisplayFlips)};
    }

    publishDisplayActivity(vblanks: number, flips: number) {
        Atomics.store(this.words, ReplyWord.DisplayFlips, flips);
        Atomics.store(this.words, ReplyWord.VBlanks, vblanks);
    }

    get displayMatches() { return Atomics.load(this.words, ReplyWord.DisplayMatches) !== 0; }

    publishFrame(frames: number, matches: boolean, generated = 0) {
        if (generated) Atomics.store(this.words, ReplyWord.GeneratedFrames, generated);
        Atomics.store(this.words, ReplyWord.DisplayMatches, Number(matches));
        Atomics.store(this.words, ReplyWord.PresentedFrames, frames);
    }

    // GeWorkerInterrupts retains one handler until interruptDone. Publish
    // the sequence last so the CPU can also service it between time slices.
    publishInterrupt(sequence: number, interrupt: GeInterrupt) {
        this.words[ReplyWord.CallbackId] = interrupt.id;
        this.words[ReplyWord.Token] = interrupt.token;
        this.words[ReplyWord.Pc] = interrupt.pc;
        this.words[ReplyWord.Finish] = +interrupt.finish;
        Atomics.store(this.words, ReplyWord.InterruptSequence, sequence);
    }

    clearInterrupt() {
        Atomics.store(this.words, ReplyWord.InterruptSequence, 0);
    }

    isInterruptPending(sequence: number) {
        return Atomics.load(this.words, ReplyWord.InterruptSequence) === sequence;
    }

    takeInterrupt(expected?: number) {
        const sequence = Atomics.load(this.words, ReplyWord.InterruptSequence);
        if (!sequence || (expected !== undefined && sequence !== expected)) return;
        // The CPU worker is the sole consumer. A delayed wakeup for an
        // already serviced interrupt must not claim the next one.
        this.clearInterrupt();
        return {sequence, id: this.words[ReplyWord.CallbackId], token: this.words[ReplyWord.Token],
            pc: this.words[ReplyWord.Pc] >>> 0, finish: !!this.words[ReplyWord.Finish]};
    }

    // A negative sequence offers the next update for this list. One atomic
    // exchange either accepts the masked address (+1 so zero is valid) or
    // closes the offer. A late sender must use the ordered port instead.
    offerStall(sequence: number) {
        Atomics.store(this.words, ReplyWord.Stall, -sequence);
    }

    tryStall(sequence: number, address: number) {
        return Atomics.compareExchange(this.words, ReplyWord.Stall, -sequence, (address & Memory.MASK) + 1) === -sequence;
    }

    // The GE opens the window for the current list before acknowledging its
    // ordered update. The CPU may then move that same list's stall forward.
    beginDecodingStall(address: number) {
        Atomics.store(this.words, ReplyWord.DecodingStall, address >>> 2);
    }

    tryAdvanceDecodingStall(address: number) {
        const current = Atomics.load(this.words, ReplyWord.DecodingStall);
        const next = (address & Memory.MASK) >>> 2;
        return current > 0 && next > current &&
            Atomics.compareExchange(this.words, ReplyWord.DecodingStall, current, next) === current;
    }

    endDecodingStall(expected = 0) {
        if (expected) {
            for (let n = 0; n < 8192; n++) {
                if (Atomics.load(this.words, ReplyWord.DecodingStall) !== expected) break;
            }
        }
        return Atomics.exchange(this.words, ReplyWord.DecodingStall, 0) << 2;
    }

    openDrawingStall(address: number) {
        Atomics.store(this.words, ReplyWord.Stall, drawingStall | ((address & Memory.MASK) >>> 2));
    }

    // A render barrier stops command fetch on a known, live list. While
    // encoding the draw, the CPU can advance its stall register directly.
    beginDrawingStall(sequence: number, address: number) {
        const previous = Atomics.compareExchange(this.words, ReplyWord.Stall, -sequence, drawingStall | ((address & Memory.MASK) >>> 2));
        if (previous === -sequence) return true;
        // The CPU won the race and is waiting for its reply. Preserve a
        // request to release the stall (zero) for the normal command path.
        if (previous <= 1 || previous > Memory.MASK + 1) return false;
        Atomics.store(this.words, ReplyWord.Stall, drawingStall | ((previous - 1) >>> 2));
        this.publish(sequence, 0);
        return true;
    }

    tryAdvanceStall(address: number, writes?: VramRange[]) {
        const current = Atomics.load(this.words, ReplyWord.Stall);
        const word = (address & Memory.MASK) >>> 2;
        if (current < drawingStall || word <= (current & stallWordMask)) return false;
        let count = (current >>> stallCountShift) & maxStallWrites;
        if (writes?.length) {
            if (count + writes.length > maxStallWrites) return false;
            // Only the CPU appends. Publish the new count with the address so
            // a racing close never consumes a partial or rejected update.
            for (const {start, end} of writes) {
                this.stallWrites[count * 2] = start;
                this.stallWrites[count * 2 + 1] = end;
                count++;
            }
        }
        const next = drawingStall | (count << stallCountShift) | word;
        return Atomics.compareExchange(this.words, ReplyWord.Stall, current, next) === current;
    }

    endDrawingStall(writes: VramRange[]) {
        const state = Atomics.exchange(this.words, ReplyWord.Stall, 0);
        const count = (state >>> stallCountShift) & maxStallWrites;
        for (let i = 0; i < count; i++) {
            writes.push({start: this.stallWrites[i * 2], end: this.stallWrites[i * 2 + 1]});
        }
        return (state & stallWordMask) << 2;
    }

    takeStall(poll = false) {
        if (poll) {
            // Bound by iteration count even when the host timer is coarse.
            for (let n = 0; n < 8192; n++) {
                if (Atomics.load(this.words, ReplyWord.Stall) >= 0) break;
            }
        }
        return Atomics.exchange(this.words, ReplyWord.Stall, 0) - 1;
    }

    publish(sequence: number, result: number, failed = false) {
        Atomics.store(this.words, ReplyWord.Result, result);
        Atomics.store(this.words, ReplyWord.Failed, Number(failed));
        Atomics.store(this.words, ReplyWord.Sequence, sequence);
        Atomics.notify(this.words, ReplyWord.Sequence);
    }

    wait(sequence: number, immediate = false, spinLimit = 4096) {
        let completed = Atomics.load(this.words, ReplyWord.Sequence);
        if (immediate) {
            // During a burst the GE is already running on the other worker.
            for (let n = 0; n < spinLimit && completed < sequence; n++) completed = Atomics.load(this.words, ReplyWord.Sequence);
        }
        while (completed < sequence) {
            const visibility = Atomics.load(this.words, ReplyWord.Visibility);
            const result = Atomics.wait(this.words, ReplyWord.Sequence, completed, 5000);
            completed = Atomics.load(this.words, ReplyWord.Sequence);
            // A suspended GE may wake after the CPU. Give the same command a
            // full foreground interval without submitting it a second time.
            if (result === 'timed-out' && completed < sequence && !(visibility & 1) &&
                Atomics.load(this.words, ReplyWord.Visibility) === visibility) {
                throw new Error('The GE worker did not answer a command.');
            }
        }
        if (completed !== sequence || Atomics.load(this.words, ReplyWord.Failed)) {
            throw new Error('The GE worker failed a command.');
        }
        return Atomics.load(this.words, ReplyWord.Result);
    }
}
