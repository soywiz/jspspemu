import type {DisplayFrameBuffer} from '../core/display';
import type {IdleGeState} from '../core/gpu/gpu_core';
import {GpuState, type SyncType} from '../core/gpu/gpu_state';
import type {BatchesTransfer, DisplayFrameState} from '../core/gpu/gpu_vertex';
import {Memory} from '../core/memory';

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
    writes: {start: number; end: number}[];
}

export type GeCommand =
    {kind: 'enqueue'; start: number; stall: number; callback: number; head: boolean; sdk: number; bytes: number} |
    {kind: 'stall'; id: number; address: number} |
    {kind: 'listStatus'; id: number; mode: SyncType; waitError: number} |
    {kind: 'drawPeek'} |
    {kind: 'break'; mode: number} |
    {kind: 'continue'; sdk: number} |
    {kind: 'dequeue'; id: number} |
    {kind: 'saveContext' | 'restoreContext'; bytes: number} |
    {kind: 'stack'; bytes: number; index: number} |
    {kind: 'registers'} |
    {kind: 'accessVram'; start: number; size: number; writing: boolean} |
    {kind: 'flushVram'};

export type GeListWait =
    {kind: 'listSync'; id: number; mode: SyncType; waitError: number} |
    {kind: 'drawSync'; mode: SyncType};

export type GeListRequest =
    {kind: 'command'; sequence: number; command: GeCommand; vram: GeVramChanges} |
    {kind: 'wait'; sequence: number; wait: GeListWait; vram: GeVramChanges} |
    {kind: 'callback'; callback: GeCallback} |
    {kind: 'uncallback'; id: number} |
    {kind: 'interruptDone'; sequence: number; vram: GeVramChanges} |
    {kind: 'vblank'; frame: DisplayFrameBuffer; vram: GeVramChanges} |
    {kind: 'finishWrites'; immediate?: DisplayFrameBuffer; vram: GeVramChanges} |
    {kind: 'snapshot'; sequence: number} |
    {kind: 'restore'; sequence: number; state: IdleGeState};

export type GeListReply =
    {kind: 'waitDone'; sequence: number; result: number} |
    {kind: 'waitNeedsGuest'; sequence: number} |
    {kind: 'interrupt'; sequence: number; interrupt: GeInterrupt} |
    {kind: 'snapshot'; sequence: number; state?: IdleGeState} |
    {kind: 'restored'; sequence: number} |
    {kind: 'error'; message: string};

export type GeRendererRequest = GeListRequest |
    {kind: 'hostDraw'; sequence: number; frame: DisplayFrameBuffer; transfer: BatchesTransfer; vram: GeVramChanges} |
    {kind: 'restoreDisplay'; sequence: number; frame: DisplayFrameState} |
    {kind: 'captureDisplay'; sequence: number} |
    {kind: 'resetLists'; sequence: number};

export type GeRendererReply = GeListReply |
    {kind: 'hostDrawDone' | 'displayRestored' | 'listsReset'; sequence: number} |
    {kind: 'displayCaptured'; sequence: number; frame: DisplayFrameState};

const enum ReplyWord { Sequence, Result, Failed, PresentedFrames, DisplayMatches, Count }
export const gePageSize = 4096;
const pageCount = Memory.EDRAM_SIZE / gePageSize;
const dataOffset = ReplyWord.Count * 4;

// Only the CPU worker blocks. The GE can keep decoding immediately after it
// has published a synchronous result, before the CPU receives its next task.
export class GeListMailbox {
    static create() {
        return new GeListMailbox(new SharedArrayBuffer(dataOffset + GpuState.contextSize + pageCount * 4));
    }

    private readonly words = new Int32Array(this.buffer, 0, ReplyWord.Count);
    readonly data = new Uint8Array(this.buffer, dataOffset, GpuState.contextSize);
    readonly pendingVram = new Int32Array(this.buffer, dataOffset + GpuState.contextSize, pageCount);

    constructor(readonly buffer: SharedArrayBuffer) {}

    get frames() { return Atomics.load(this.words, ReplyWord.PresentedFrames); }
    get displayMatches() { return Atomics.load(this.words, ReplyWord.DisplayMatches) !== 0; }

    publishFrame(frames: number, matches: boolean) {
        Atomics.store(this.words, ReplyWord.DisplayMatches, Number(matches));
        Atomics.store(this.words, ReplyWord.PresentedFrames, frames);
    }

    publish(sequence: number, result: number, failed = false) {
        Atomics.store(this.words, ReplyWord.Result, result);
        Atomics.store(this.words, ReplyWord.Failed, Number(failed));
        Atomics.store(this.words, ReplyWord.Sequence, sequence);
        Atomics.notify(this.words, ReplyWord.Sequence);
    }

    wait(sequence: number) {
        let completed = Atomics.load(this.words, ReplyWord.Sequence);
        while (completed < sequence) {
            if (Atomics.wait(this.words, ReplyWord.Sequence, completed, 5000) === 'timed-out') {
                throw new Error('The GE worker did not answer a command.');
            }
            completed = Atomics.load(this.words, ReplyWord.Sequence);
        }
        if (completed !== sequence || Atomics.load(this.words, ReplyWord.Failed)) {
            throw new Error('The GE worker failed a command.');
        }
        return Atomics.load(this.words, ReplyWord.Result);
    }
}
