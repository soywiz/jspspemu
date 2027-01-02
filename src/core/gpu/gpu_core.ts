import "../../emu/global"

import { GpuStats } from './gpu_stats';
import { Memory } from '../memory';
import { IPspDisplay } from '../display';
import { GpuOpCodes as Op } from './gpu_opcodes';
import { GpuState, VertexInfo, ColorEnum, PrimitiveType, IndexEnum, NumericEnum, DisplayListStatus, SyncType, GuBlendingEquation, GuBlendingFactor, drawingEnd, lcdHeight, renderHeight } from './gpu_state';
import { OptimizedDrawBuffer, OptimizedBatch, type TextureFootprint, readVertexComponent, releaseResidentTexture } from './gpu_vertex';
import { continuesDepthStrips, copyGeTransfer, copyVramStrip, DepthStrips, geUploadRange, isTileReduction, prepareGeTransfer, transferUsesVram } from './gpu_transfer';
import {GpuBoundingBox} from './gpu_bounds';
import {PatchBuffer} from './gpu_bezier';
import {ImmediateFlags, ImmediateVertices, immediateVertexType} from './gpu_immediate';
import {Stream} from "../../global/stream";
import {registerStateCallback} from "../../global/state_callback";
import {addressToHex, Cancelable, Microtask, PromiseFast, Signal1, Signal2, UidCollection, WatchValue} from "../../global/utils";
import {MathUtils} from "../../global/math";
import {CpuState} from "../cpu/cpu_core";
import {InterruptHandler, InterruptManager, PspInterrupts} from "../interrupt";
import {EmulatorUI} from "../../ui/emulator_ui";
import {Component, EmulatedClock} from "../component";
import {PixelConverter, PixelFormat} from "../pixelformat";
import {SceKernelErrors} from "../../hle/SceKernelErrors";

const singleCallTest = false;

const enum PrimDrawType {
	SINGLE_DRAW = 0,
	BATCH_DRAW = 1,
	BATCH_DRAW_DEGENERATE = 2,
}

const DRAW_TYPE_CONV = [
    PrimDrawType.BATCH_DRAW, // Points = 0
    PrimDrawType.BATCH_DRAW, // Lines = 1,
    PrimDrawType.SINGLE_DRAW, // LineStrip = 2. Repeating endpoints still connects separate strips.
    PrimDrawType.BATCH_DRAW, // Triangles = 3,
    PrimDrawType.BATCH_DRAW_DEGENERATE, // TriangleStrip = 4,
    PrimDrawType.SINGLE_DRAW, // TriangleFan = 5,
    PrimDrawType.BATCH_DRAW, // Sprites = 6,
];

function bool1(p: number) { return p != 0; }
function param1(p: number, offset: number) { return (p >> offset) & 0x1; }
function param2(p: number, offset: number) { return (p >> offset) & 0x3; }
function param3(p: number, offset: number) { return (p >> offset) & 0x7; }
function param4(p: number, offset: number) { return (p >> offset) & 0xF; }
function param5(p: number, offset: number) { return (p >> offset) & 0x1F; }
function param8(p: number, offset: number) { return (p >> offset) & 0xFF; }
function param10(p: number, offset: number) { return (p >> offset) & 0x3FF; }
function param16(p: number, offset: number) { return (p >> offset) & 0xFFFF; }
function param24(p: number) { return p & 0xFFFFFF; }

let dumpFrameCommands = false;
const dumpFrameCommandsList: string[] = [];
const displayListIdBase = 0x35000000;
const displayListCount = 64;
// Bound the amount of vertex data retained before submitting the line list.
const lineStripBatchSegments = 128;

const enum GeSignal {
	Suspend = 0x01,
	Continue = 0x02,
	Pause = 0x03,
	Sync = 0x08,
	Jump = 0x10,
	Call = 0x11,
	Return = 0x12,
	RelativeJump = 0x13,
	RelativeCall = 0x14,
	OriginJump = 0x15,
	OriginCall = 0x16,
	FirstTextureSignal = 0x20,
	LastTextureSignal = 0x38,
	DebugBreak = 0xf0,
	DebugBreakAlt = 0xff,
}

// A PRIM continuation reuses the vertices still needed by the previous primitive.
class PrimitiveContinuation {
    private static readonly indexMask = 3 << 11;
    private static readonly positionMask = 3 << 7;
    type = PrimitiveType.KeepPrevious;
    count = 0;
    sequenceCount = 0;
    private readonly format = new VertexInfo();
    private data = new Uint8Array(0);

    reset(type = PrimitiveType.KeepPrevious) {
        this.type = type;
        this.count = this.sequenceCount = 0;
    }

    remember(format: VertexInfo, vertices: Uint8Array, stride: number, count: number,
             indices?: Uint8Array | Uint16Array, base = 0, sequenceCount = count) {
        this.sequenceCount = sequenceCount;
        switch (this.type) {
            case PrimitiveType.Lines:
            case PrimitiveType.Sprites: this.count = count % 2; break;
            case PrimitiveType.Triangles: this.count = count % 3; break;
            case PrimitiveType.LineStrip: this.count = Math.min(count, 1); break;
            case PrimitiveType.TriangleFan:
            case PrimitiveType.TriangleStrip: this.count = Math.min(count, 2); break;
            default: this.count = 0; break;
        }
        if (this.count === 0) return;
        if (!this.sameLayout(format)) this.format.copyFrom(format);
        const bytes = this.count * stride;
        if (this.data.length < bytes) this.data = new Uint8Array(bytes);
        // A fan carries its anchor, but all other non-indexed primitives
        // resume from a contiguous suffix of the final PRIM in the batch.
        if (!indices && this.type !== PrimitiveType.TriangleFan) {
            const end = base + count * stride;
            if (end > vertices.length) this.data.fill(0, 0, bytes);
            this.data.set(vertices.subarray(end - bytes, end));
            return;
        }
        for (let index = 0; index < this.count; index++) {
            const vertex = this.type === PrimitiveType.TriangleFan && index === 0 ? 0 : count - this.count + index;
            const offset = base + (indices ? indices[vertex] : vertex) * stride;
            const start = index * stride;
            this.data.fill(0, start, start + stride);
            this.data.set(vertices.subarray(offset, offset + stride), start);
        }
    }

    sameLayout(format: VertexInfo) {
        return ((this.format.hash ^ format.hash) & ~PrimitiveContinuation.indexMask) === 0;
    }

    canWidenPosition(format: VertexInfo) {
        const changes = (this.format.hash ^ format.hash) & ~PrimitiveContinuation.indexMask;
        return (changes & ~PrimitiveContinuation.positionMask) === 0 &&
            this.format.position === NumericEnum.Short && format.position === NumericEnum.Float;
    }

    copyTo(vertices: Uint8Array, format: VertexInfo, stride: number, count: number) {
        if (count === 0) return;
        if (this.sameLayout(format)) {
            vertices.set(this.data.subarray(0, count * stride));
            return;
        }

        // The position follows the other attributes, which can retain their encoded values.
        const previous = this.format;
        const source = new DataView(this.data.buffer);
        const target = new DataView(vertices.buffer);
        const morphCount = previous.realMorphingVertexCount;
        const scale = format.transform2D ? 1 : 1 / 32768;
        for (let vertex = 0; vertex < count * morphCount; vertex++) {
            const from = vertex * previous.size;
            const to = vertex * format.size;
            vertices.set(this.data.subarray(from, from + previous.positionOffset), to);
            for (let axis = 0; axis < 3; axis++) {
                const component = from + previous.positionOffset + axis * 2;
                const position = format.transform2D && axis === 2 ? source.getUint16(component, true) : source.getInt16(component, true);
                target.setFloat32(to + format.positionOffset + axis * 4, position * scale, true);
            }
        }
    }
}

export class PspGpuList {
    // The test uses these buffers synchronously; only its visibility result belongs to the list.
    private static readonly boundingBox = new GpuBoundingBox();
    private static readonly signalExit = registerStateCallback('gpu.signalExit', (
        {list, handler}: {list: PspGpuList, handler: InterruptHandler},
    ) => {
        list.pendingSignals.delete(handler);
        if (list.suspendedSignal === handler) {
            list.suspendedSignal = null;
            // The guest may patch subsequent commands in a SIGNAL callback.
            if (list.submittedWords) {
                const bytes = list.memory.readGeBytes(list.start4 << 2, list.submittedWords.byteLength);
                new Uint8Array(list.submittedWords.buffer, list.submittedWords.byteOffset, bytes.length).set(bytes);
            }
            list.runner.schedule();
        }
    });
    private static readonly finishEntered = registerStateCallback('gpu.finishEntered', (list: PspGpuList) => {
        list.status = DisplayListStatus.Completed;
    });
    private static readonly finishExit = registerStateCallback('gpu.finishExit', (
        {list, handler}: {list: PspGpuList, handler: InterruptHandler},
    ) => {
        if (list.pendingFinish !== handler) return;
        list.pendingFinish = null;
        list.complete();
        list.runner.schedule();
    });
    private static readonly finishTimerCallback = registerStateCallback('gpu.finishTimer', (
        {list, handler}: {list: PspGpuList, handler: InterruptHandler},
    ) => list.raiseFinish(handler));
    private static readonly finishAfterRender = registerStateCallback('gpu.finishAfterRender', (
        {list, handler}: {list: PspGpuList, handler: InterruptHandler},
    ) => {
        if (list.pendingFinish === handler && list.finishAwaitingRender) list.raiseFinish(handler);
    });

    start4 = 0;
    private submittedWords?: Uint32Array;
    compiledSdkVersion = 0;
    current4: number = 0
    stall4: number = 0
    private activeStall4 = 0;
	callbackId: number = 0
    private context: Stream | null = null;
    private contextSaved = false;
    private offset = 0;
    private pauseSignal: number | null = null;
    private syncSignal = false;
    private invalidSignal = false;
    private pendingSignals = new Set<InterruptHandler>();
    private suspendedSignal: InterruptHandler | null = null;
    private pendingFinish: InterruptHandler | null = null;
    private finishWaitingForHost = false;
    private operationDeadline = 0;
    private finishTimer?: () => void;
    private readonly continuation = new PrimitiveContinuation();
    private readonly immediate = new ImmediateVertices();
    private boundsVisible = false;
    stackAddress = 0;
    valid = false;
    completed = false;
    started = false;
	interrupted = false;
	status = DisplayListStatus.Paused;
    private readonly completion = new Signal1<number | Error>();
	errorCount: number = 0;

	constructor(public id: number, public stats: GpuStats, public memory: Memory, private runner: PspGpuListRunner,
	            public gpu: PspGpu, public state: GpuState, private clock?: EmulatedClock) {
    }

    complete() {
        this.submittedWords = undefined;
        if (this.context && this.contextSaved) this.state.restoreContext(this.context);
        this.context = null;
        this.completed = true;
        this.status = DisplayListStatus.Completed;
		this.runner.deallocate(this);
        this.completion.dispatch(0);
        this.completion.clear();
    }

    invalidate() {
        this.submittedWords = undefined;
        this.valid = false;
        this.context = null;
        for (const signal of this.pendingSignals) signal.enabled = false;
        this.pendingSignals.clear();
        this.suspendedSignal = null;
        if (this.pendingFinish) this.pendingFinish.enabled = false;
        this.pendingFinish = null;
        this.finishTimer?.();
        this.finishTimer = undefined;
    }

	private callstack: {return4: number, offset: number, base: number, signal: boolean}[] = [];

	get awaitingPauseFinish() { return this.pauseSignal !== null; }

	getStack(index: number, destination: Stream | null) {
		if (index >= this.callstack.length) return SceKernelErrors.ERROR_INVALID_INDEX;
		if (index >= 0 && destination && destination.available >= 32) {
			const entry = this.callstack[index];
			const output = destination.slice();
			output.writeUInt32(0).writeUInt32(entry.return4 << 2).writeUInt32(entry.offset);
			output.position = 7 * 4;
			output.writeUInt32((Op.BASE << 24) | entry.base);
		}
		return this.callstack.length;
	}

	private call(target4: number, return4: number, signal = false) {
		const depth = this.callstack.length;
		if (depth >= 255) return return4;
		// A signal CALL saves the two hardware return slots before starting its sublist.
		if (!signal && depth >= 2 && !this.callstack[depth - 1].signal && !this.callstack[depth - 2].signal) return return4;
		this.callstack.push({return4, offset: this.state.baseOffset, base: this.state.data[Op.BASE], signal});
		return target4;
	}

	private returnFromCall(current4: number, restoreBase: boolean) {
		const entry = this.callstack.pop();
		if (!entry) return current4;
		this.state.baseOffset = entry.offset;
		if (restoreBase) this.state.data[Op.BASE] = entry.base;
		return entry.return4;
	}

	private executeSignal(signal: number, end: number, current4: number) {
		const type = param8(signal, 16);
		const token = param16(signal, 0);
		this.syncSignal = type === GeSignal.Sync;
		switch (type) {
			case GeSignal.Suspend:
			case GeSignal.Continue:
				this.current4 = current4;
				this.notifyCallback(token, current4, type);
				return current4;
			case GeSignal.Pause:
				this.pauseSignal = token;
				return current4;
			case GeSignal.Sync:
			case GeSignal.DebugBreak:
			case GeSignal.DebugBreakAlt:
				return current4;
			case GeSignal.Return:
				return this.returnFromCall(current4, true);
			case GeSignal.Jump:
			case GeSignal.Call:
			case GeSignal.RelativeJump:
			case GeSignal.RelativeCall:
			case GeSignal.OriginJump:
			case GeSignal.OriginCall: {
				let target = ((token << 16) | param16(end, 0)) & ~3;
				if (type === GeSignal.RelativeJump || type === GeSignal.RelativeCall) {
					target += (current4 - 2) << 2;
				} else if (type === GeSignal.OriginJump || type === GeSignal.OriginCall) {
					target = this.state.getAddressRelativeToBaseOffset(param24(target));
				}
				if (!this.memory.isValidAddress(target)) return current4;
				const target4 = (target & Memory.MASK) >>> 2;
				return type === GeSignal.Call || type === GeSignal.RelativeCall || type === GeSignal.OriginCall
					? this.call(target4, current4, true) : target4;
			}
		}
		// Unknown signals leave the list busy until the firmware resets the queue.
		// The texture and palette range encodes address updates.
		this.invalidSignal = type < GeSignal.FirstTextureSignal || type > GeSignal.LastTextureSignal;
		console.warn('Unsupported GE signal', type);
		return current4;
	}

    private notifyCallback(token: number, pc4: number, type: GeSignal.Suspend | GeSignal.Continue | GeSignal.Pause) {
        const handler = this.makeInterrupt(token, pc4, false);
        if (!handler.address) return;
        if (type === GeSignal.Suspend) this.suspendedSignal = handler;
        else this.submittedWords = undefined;
        handler.onExit = PspGpuList.signalExit({list: this, handler});
        this.pendingSignals.add(handler);
        // CONTINUE lets the GE reach the next stall or FINISH while the interrupt is pending.
        if (type === GeSignal.Continue) this.gpu.interrupts.queueHandler(handler);
        else this.gpu.interrupts.enqueue(handler);
    }

    private makeInterrupt(token: number, pc4: number, finish: boolean, onEnter?: () => void) {
        const address = this.compiledSdkVersion <= 0x02000010 ? 0 : pc4 << 2;
        return this.gpu.makeInterrupt(this.callbackId, token, address, finish, onEnter);
    }

	primBatchPrimitiveType: number = -1;
    private batchLinePairs = false;
    private batchCull?: number;
    private batchTextureChecked = false;

	finishPrimBatch(footprint?: TextureFootprint) {
        this.batchTextureChecked = false;
		if (this.gpu.drawBuffer.hasElements) {
			this.batchPrimCount = 0;
            const primitive = this.batchLinePairs ? PrimitiveType.Lines : this.primBatchPrimitiveType;
            this.primBatchPrimitiveType = -1;
            this.batchLinePairs = false;
            if (this.gpu.drawBuffer.discardAntialiasLines(this.state, primitive)) return;
            const batch = this.gpu.drawBuffer.createBatch(this.state, primitive, footprint);
            if (this.batchCull !== undefined) {
                // Only the host draw uses the first direction. Keep the final
                // CULL register for subsequent PRIMs and GE context saves.
                batch.stateData[Op.CULL] = this.batchCull;
                this.batchCull = undefined;
            }
            this.gpu.queueBatch(batch, footprint?.destination);
			if (dumpFrameCommands) dumpFrameCommandsList.push(`<BATCH:${batch.indexCount}>`);
			this.stats.batchCount++;
		}
	}

	private writeMatrixValue(cursor: number, offset: number, length: number, mask: number, value: number) {
		const data = this.state.data;
		const index = data[cursor] & mask;
		const bits = (value << 8) >>> 0;
		if (index < length && data[offset + index] !== bits) {
			// Snapshot queued geometry before changing the matrix used to draw it.
			this.finishPrimBatch();
			data[offset + index] = bits;
		}
		data[cursor] = (index + 1) & mask;
	}

	batchPrimCount = 0;
	//private showOpcodes = true;
	private showOpcodes = false;
	private opcodes: string[] = [];
	private finish(token: number, nextPC4: number) {
        // The guest may reuse the render target as list memory as soon as FINISH is reported.
        const drawDelay = this.gpu.drawSyncDelay();
        const renderPending = this.gpu.finishRenderTargetWrites();
        const handler = this.makeInterrupt(token, nextPC4, true, PspGpuList.finishEntered(this));
        this.current4 = nextPC4;
        this.pendingFinish = handler;
        this.finishAwaitingRender = false;
        handler.onExit = PspGpuList.finishExit({list: this, handler});
        const remaining = this.clock ? this.operationDeadline - this.clock.microseconds : 0;
        // A short draw can finish during the syscall even when WebGPU still owes a readback.
        this.finishWaitingForHost = renderPending && !drawDelay && remaining <= 0 && !this.pendingSignals.size;
        if (this.clock && remaining > 0) {
            this.finishTimer = this.clock.schedule(remaining, PspGpuList.finishTimerCallback({list: this, handler}));
        } else {
            this.raiseFinish(handler);
        }
    }

    get hostOnlyFinish() {
        return this.pendingFinish !== null && this.finishWaitingForHost;
    }

    get canReuseCommandBuffer() {
        return this.pendingFinish !== null && !this.pendingSignals.size &&
            (this.finishAwaitingRender || this.gpu.interrupts.isInTransit(this.pendingFinish));
    }

    private finishAwaitingRender = false;

    private raiseFinish(handler: InterruptHandler) {
        this.finishTimer?.();
        this.finishTimer = undefined;
        if (this.gpu.renderPending) {
            if (!this.finishAwaitingRender) {
                this.finishAwaitingRender = true;
                this.gpu.waitForRender().thenFast(PspGpuList.finishAfterRender({list: this, handler}));
            }
            return;
        }
        this.finishAwaitingRender = false;
        if (!handler.address && this.pendingSignals.size === 0) this.status = DisplayListStatus.Completed;
        this.gpu.interrupts.enqueue(handler);
    }

	get isStalled() {
		return !this.pendingFinish && !this.suspendedSignal && !this.invalidSignal && this.stall4 !== 0 && this.current4 === this.stall4;
	}

    get busyDrawing() {
        return !this.suspendedSignal && this.status !== DisplayListStatus.Completed && this.status !== DisplayListStatus.Paused;
    }

    get requiresGuestProgress() { return this.invalidSignal || this.isStalled || this.status === DisplayListStatus.Paused; }

	get syncStatus() {
		if (this.suspendedForOldSdk) return DisplayListStatus.Paused;
		// A list displaced by a head enqueue still reports its break until the GE resumes it.
		return this.interrupted && this.status === DisplayListStatus.Queued ? DisplayListStatus.Paused : this.status;
	}

	private get suspendedForOldSdk() {
		return this.suspendedSignal !== null && this.compiledSdkVersion <= 0x02000010;
	}

    get hasMoreInstructions() {
		const atStall = this.activeStall4 !== 0 && this.current4 === this.activeStall4;
		return !this.gpu.renderPending && this.valid && !this.completed && !this.pendingFinish && !this.suspendedSignal && !this.invalidSignal &&
			!atStall && this.status !== DisplayListStatus.Paused;
	}
	
    // The CPU can reuse a finished command buffer while the host worker is
    // still drawing. Keep only the submitted instructions, never freeze vertex,
    // texture or transfer reads, and fetch external subroutines from the bus.
    setSubmittedWords(words?: Uint32Array) { this.submittedWords = words; }

    private commandWord(address4: number) {
        const words = this.submittedWords;
        const index = (address4 - this.start4) >>> 0;
        return words && index < words.length ? words[index] : this.memory.readGeWord(address4);
    }

	private runUntilStallInner() {
		let memory = this.memory;
		//let showOpcodes = this.showOpcodes;
		let stall4 = this.activeStall4;
		let state = this.state;
		let totalCommandsLocal = 0;
		let current4 = this.current4;
		let localPrimCount = 0;
		let stats = this.stats;
        let strips: DepthStrips | undefined;
        const flushStrips = () => {
            strips?.flush(memory, state, this.gpu.drawBuffer.renderer);
            strips = undefined;
        };
		//let startTime = 0;
		loop: while (totalCommandsLocal < 30000 && (stall4 === 0 || current4 !== stall4)) {
            const address = current4 << 2;
            if (Memory.isVramAddress(address)) {
                if (strips) flushStrips();
                if (this.gpu.readsRenderTarget(address, 4)) {
                    this.finishPrimBatch();
                    if (this.gpu.renderBarrier(this)) break;
                }
            }
			totalCommandsLocal++;
			let instructionPC4 = current4++;
			let instruction = this.commandWord(instructionPC4);
			let op = (instruction >> 24) & 0xFF;
			let p = instruction & 0xFFFFFF;
            if (strips && (!continuesDepthStrips(op) || (op === Op.PRIM &&
                (p !== ((PrimitiveType.Sprites << 16) | 2) || Memory.isVramAddress(state.vertexAddress))))) flushStrips();
			
			if (dumpFrameCommands) {
				dumpFrameCommandsList.push(`${Op[op]}:${addressToHex(p)}`);
			}

			switch (op) {
				case Op.PRIM: {
                    if (!strips && p === ((PrimitiveType.Sprites << 16) | 2) && state.texture.pixelFormat === PixelFormat.PALETTE_T32) {
                        const tile = this.gpu.independentClutSprite(state);
                        if (tile) {
                            this.current4 = current4;
                            localPrimCount++;
                            this.prim(p, tile.vertices);
                            this.finishPrimBatch();
                            this.gpu.recordClutSprite(tile.run);
                            break;
                        }
                    }
                    const tile = this.gpu.drawBuffer.screenTile(state, param3(p, 16), param16(p, 0), this.vertexInfo);
                    // Finish any earlier users of the scratch page before a
                    // RAM texture reduction writes it directly on the GE worker.
                    const reduction = param3(p, 16) === PrimitiveType.Sprites && !tile && isTileReduction(state) &&
                        this.gpu.fastReductionScale && !this.gpu.canCopyVramStrip;
                    // A change to any texture range ends the batch. Indexed
                    // meshes also invalidate the check when adding a target.
                    // A tile only checks part of the image, so never reuse its result.
                    if (reduction || tile || !this.batchTextureChecked) {
                        if (reduction || this.gpu.textureReadsRenderTarget(state, false, tile?.footprint)) {
                            this.finishPrimBatch();
                            if (this.gpu.renderBarrier(this)) {
                                // Retry this instruction once WebGPU has made the texture visible in VRAM.
                                current4 = instructionPC4;
                                break loop;
                            }
                        } else this.batchTextureChecked = !tile;
                    }
                    this.current4 = current4;
					localPrimCount++;
                    let queued: Uint8Array | undefined;
                    if (!tile && p === ((PrimitiveType.Sprites << 16) | 2) &&
                        (strips || state.texture.pixelFormat === PixelFormat.PALETTE_T16) && this.gpu.canCopyVramStrip) {
                        strips ??= new DepthStrips();
                        queued = strips.add(memory, state);
                    }
                    if (strips && (!queued || strips.complete)) flushStrips();
					if (this.prim(param24(p), tile?.vertices, queued) == PrimAction.FLUSH_PRIM) {
						this.finishPrimBatch(tile?.footprint);
					}
					current4 = this.current4;
					//stats.primCount++;
					break;
				}
				case Op.VAP:
					this.finishPrimBatch();
                    if (this.immediate.usesTexture(p) && this.gpu.textureReadsRenderTarget(state, true) &&
                            this.gpu.renderBarrier(this)) {
                        current4 = instructionPC4;
                        break loop;
                    }
					localPrimCount += this.drawImmediate(p);
					break;
				case Op.VSCX: case Op.VSCY: case Op.VSCZ:
				case Op.VTCS: case Op.VTCT: case Op.VTCQ: case Op.VCV: case Op.VFC: case Op.VSCV:
					break;
				case Op.BEZIER:
				case Op.SPLINE:
					this.finishPrimBatch();
					if (this.gpu.textureReadsRenderTarget(state) && this.gpu.renderBarrier(this)) {
                        current4 = instructionPC4;
                        break loop;
                    }
					localPrimCount++;
					this.drawPatch(p, op === Op.SPLINE);
					break;
				case Op.BOUNDINGBOX:
					this.finishPrimBatch();
					this.boundsVisible = this.testBoundingBox(param16(p, 0));
					break;
				case Op.END: {
                    this.gpu.beforeListEnd(this);
					this.finishPrimBatch();
					const previous = this.commandWord(instructionPC4 - 1);
					if ((previous >>> 24) === Op.SIGNAL) {
						current4 = this.executeSignal(previous, p, current4);
						if (!this.valid || this.suspendedSignal || this.invalidSignal || this.status === DisplayListStatus.Paused) break loop;
						stall4 = this.activeStall4;
						break;
					}
					if ((previous >>> 24) === Op.FINISH && this.pauseSignal !== null) {
						const token = this.pauseSignal;
						this.pauseSignal = null;
						this.status = DisplayListStatus.Paused;
						this.current4 = current4;
						this.notifyCallback(token, current4, GeSignal.Pause);
						break loop;
					}
					if ((previous >>> 24) === Op.FINISH && this.syncSignal) {
						// GE SIGNAL SYNC consumes the next FINISH/END pair as a barrier.
						this.syncSignal = false;
						break;
					}
					if ((previous >>> 24) === Op.FINISH) this.finish(param16(previous, 0), current4);
					else this.complete();
					break loop;
				}
				case Op.TFLUSH: this.gpu.textureFlush(state); this.finishPrimBatch(); break;
				case Op.TSYNC: this.gpu.textureSync(state); break;
				case Op.CLOAD:
					this.finishPrimBatch();
					if (this.gpu.readsRenderTarget(state.texture.clut.address, state.texture.clut.loadSize(p)) &&
						this.gpu.renderBarrier(this)) {
						current4 = instructionPC4;
						break loop;
					}
					state.texture.clut.load(memory, p);
					break;
				case Op.TRXKICK: {
					this.finishPrimBatch();
					if (this.gpu.transferNeedsBarrier(state.data, p)) {
						prepareGeTransfer(memory, state.data, p, this.gpu.drawBuffer.renderer);
						if (this.gpu.renderBarrier(this)) {
							// Run the copy once earlier draws are visible in VRAM.
							current4 = instructionPC4;
							break loop;
						}
					}
					const bytes = copyGeTransfer(memory, state.data, p, this.gpu.drawBuffer.renderer);
                    // A GE copy can patch the rest of the command stream in RAM.
                    if (!transferUsesVram(state.data[Op.TRXDBW])) this.submittedWords = undefined;
					if (this.clock) {
						// Estimate block-transfer throughput at the PSP's default GE clock.
						this.operationDeadline = Math.max(this.operationDeadline, this.clock.microseconds) + bytes * (1.6 / 222);
					}
					break;
				}
				case Op.NOP: break;
				case Op.DUMMY: break;
				case Op.BJUMP:
					if (this.boundsVisible) break;
					// An invisible bounding box takes the same relative jump as JUMP.
				case Op.JUMP:
					current4 = state.getAddressRelativeToBaseOffset(p & ~3) >>> 2;
					break;
				case Op.CALL:
					current4 = this.call(state.getAddressRelativeToBaseOffset(p & ~3) >>> 2, current4);
					break;
				case Op.RET:
					current4 = this.returnFromCall(current4, false);
					break;
				case Op.FINISH: break;
				case Op.SIGNAL: break;
				
				case Op.PROJMATRIXDATA: {
					const index = state.data[Op.PROJMATRIXNUMBER];
					// Excess words wrap for CPU reads while the transform unit ignores them.
					state.data[Op.MAT_PROJ_READBACK + (index & 0xF)] = index < 16 ? 0 : p + 1;
					this.writeMatrixValue(Op.PROJMATRIXNUMBER, Op.MAT_PROJ, 16, 0xFFFFFF, p);
					break;
				}
				case Op.VIEWMATRIXDATA: this.writeMatrixValue(Op.VIEWMATRIXNUMBER, Op.MAT_VIEW, 12, 0xF, p); break;
				case Op.WORLDMATRIXDATA: this.writeMatrixValue(Op.WORLDMATRIXNUMBER, Op.MAT_WORLD, 12, 0xF, p); break;
				case Op.BONEMATRIXDATA: this.writeMatrixValue(Op.BONEMATRIXNUMBER, Op.MAT_BONES, 96, 0x7F, p); break;
				case Op.TGENMATRIXDATA: this.writeMatrixValue(Op.TGENMATRIXNUMBER, Op.MAT_TEXTURE, 12, 0xF, p); break;

                // Selecting the next element leaves the matrix used by queued primitives intact.
                case Op.BONEMATRIXNUMBER:
                case Op.WORLDMATRIXNUMBER:
                case Op.VIEWMATRIXNUMBER:
                case Op.TGENMATRIXNUMBER: break;
                case Op.PROJMATRIXNUMBER:
                    state.data[op] = p & 0xF;
                    continue;

				// No invalidate prim
				case Op.BASE: break;
				case Op.IADDR: state.indexAddress = state.getAddressRelativeToBaseOffset(p); break;
				case Op.VADDR: state.vertexAddress = state.getAddressRelativeToBaseOffset(p); break;
				case Op.OFFSETADDR: state.baseOffset = p << 8; break;
				case Op.ORIGIN: state.baseOffset = instructionPC4 << 2; break;
                case Op.CULL:
                    if (state.data[op] === p || !this.gpu.drawBuffer.hasElements) break;
                    if (p <= 1 && state.data[op] <= 1 && this.primBatchPrimitiveType === PrimitiveType.TriangleStrip &&
                        !Memory.isVramAddress(state.texture.mipmap.address) &&
                        this.gpu.drawBuffer.canBatchMipmappedStrip(state, this.vertexInfo)) {
                        this.batchCull ??= state.data[op];
                    } else this.finishPrimBatch();
                    break;
                case Op.TBIAS: {
                    if (state.data[op] === p || !this.gpu.drawBuffer.hasElements) break;
                    // Auto and constant LOD share the filtered mesh path. Keep
                    // changes to slope mode and reserved bits as batch boundaries.
                    const sameMode = !((state.data[op] ^ p) & 0xffff);
                    const autoOrConstant = !((state.data[op] | p) & 0xfffe);
                    if ((sameMode || autoOrConstant) && this.primBatchPrimitiveType === PrimitiveType.TriangleStrip &&
                        this.gpu.drawBuffer.canBatchMipmappedStrip(state, this.vertexInfo)) {
                        this.gpu.drawBuffer.endMipBiasRun(state.texture.mipmapBias, state.texture.levelMode);
                    } else this.finishPrimBatch();
                    break;
                }

				default: if (state.data[op] != p) this.finishPrimBatch(); break;
			}
			state.data[op] = p;
		}

        if (strips) flushStrips();
		this.current4 = current4;
		this.finishPrimBatch();

		this.stats.totalStalls++;
		this.stats.primCount = localPrimCount;
		this.stats.totalCommands += totalCommandsLocal;
		if (!this.completed && !this.pendingFinish) {
			if (this.pauseSignal !== null) this.status = DisplayListStatus.Paused;
			else if (this.status !== DisplayListStatus.Paused) {
				this.status = this.isStalled ? DisplayListStatus.Stalling : DisplayListStatus.Drawing;
			}
		}
	}

	vertexInfo = new VertexInfo();

    private testBoundingBox(count: number) {
        if (count === 0) return false;
        this.gpu.queueBoundingWork(count);
        const state = this.state;
        const address = state.vertexAddress;
        if (!this.memory.isValidAddress(address)) return true;
        const format = this.vertexInfo.setState(state);
        const indices = format.hasIndex
            ? this.readPrimitiveIndices(format.index, count, Memory.isVramAddress(state.indexAddress)) : undefined;
        const stride = format.size * format.realMorphingVertexCount;
        if (!indices) state.vertexAddress += stride * count;
        if (Memory.isVramAddress(address)) {
            const bytes = this.readPrimitiveVertices(address, stride, count, indices);
            const vertices = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            return PspGpuList.boundingBox.isVisible(state, format, vertices, count, indices);
        }
        return PspGpuList.boundingBox.isVisible(state, format, this.memory.getPointerDataView(address), count, indices);
    }

    private readPrimitiveVertices(address: number, stride: number, count: number, indices?: ArrayLike<number>) {
        if (indices) {
            count = 0;
            for (let i = 0; i < indices.length; i++) count = Math.max(count, indices[i] + 1);
        }
        return this.memory.readGeBytes(address, Math.min(stride * count, this.memory.availableAfterAddress(address)));
    }

    private readPrimitiveIndices(type: IndexEnum, count: number, uncached = true): Uint8Array | Uint16Array {
        const address = this.state.indexAddress;
        const size = count * (1 << (type - 1));
        this.state.indexAddress += size;
        const bytes = uncached ? this.memory.readGeBytes(address, size) : this.memory.getPointerU8Array(address, size);
        if (type === IndexEnum.Byte) return bytes;
        const words = new Uint16Array(bytes.buffer, bytes.byteOffset, size / 2);
        if (type === IndexEnum.Short) return words;

        // The GE reads four bytes per index and uses only the low 16 bits for PRIM.
        const indices = new Uint16Array(count);
        for (let vertex = 0; vertex < count; vertex++) indices[vertex] = words[vertex * 2];
        return indices;
    }

    private canBatchLineStrip(vertex: VertexInfo, count: number) {
        const {state} = this;
        if (count < 2 || count > lineStripBatchSegments + 1 || vertex.hasIndex || vertex.transform2D || vertex.hasWeight ||
            !vertex.hasPosition || vertex.realMorphingVertexCount !== 1 || !this.gpu.drawBuffer.renderer?.fastTextureScale ||
            !state.isTextured || state.texture.mipmapMaxLevel || state.stencil.enabled || state.logicOp.enabled || state.dithering.enabled ||
            state.lineSmoothState.enabled || state.drawPixelFormat !== PixelFormat.RGBA_8888 ||
            (state.data[Op.PMSKC] & 0xffffff) || Memory.isVramAddress(state.texture.mipmap.address) ||
            this.gpu.readsRenderTarget(state.vertexAddress, count * vertex.size)) return false;

        // These combinations use ordered native blending, without sampling a
        // snapshot of the destination between the original strips.
        const blend = state.blending;
        if (!blend.enabled) return true;
        const source = blend.functionSource, destination = blend.functionDestination;
        return blend.equation === GuBlendingEquation.Add && (
            (source === GuBlendingFactor.GU_SRC_ALPHA && destination === GuBlendingFactor.GU_ONE_MINUS_SRC_ALPHA) ||
            (source === GuBlendingFactor.GU_FIX && destination === GuBlendingFactor.GU_FIX &&
                ((state.data[Op.SFIX] ^ state.data[Op.DFIX]) & 0xffffff) === 0xffffff));
    }

	private prim(p: number, tile?: Uint8Array, queued?: Uint8Array):PrimAction {
        const vertexCount = param16(p, 0);
        const primitiveType = <PrimitiveType>param3(p, 16);
        const state = this.state;
        const vertexInfo = this.vertexInfo.setState(state);
        // Only the host batch changes topology. A later KEEP_PREVIOUS must
        // resume the last guest PRIM, including its original vertex count.
        const joinStrip = primitiveType === PrimitiveType.Triangles &&
            this.primBatchPrimitiveType === PrimitiveType.TriangleStrip &&
            this.gpu.drawBuffer.canJoinTriangleList(state, vertexInfo, vertexCount);
        const batchLines = primitiveType === PrimitiveType.LineStrip && this.canBatchLineStrip(vertexInfo, vertexCount);
        const batchIndexed = vertexInfo.hasIndex && this.gpu.drawBuffer.canBatchIndexedMesh(state, vertexInfo, primitiveType, vertexCount);
        const batchType = batchIndexed ? PrimitiveType.Triangles : primitiveType;
        const lineBatchFull = batchLines && this.gpu.drawBuffer.batchIndexCount + (vertexCount - 1) * 2 > lineStripBatchSegments * 2;
        if (((!joinStrip && this.primBatchPrimitiveType !== batchType) || (vertexInfo.hasIndex && !batchIndexed) ||
            batchLines !== !!this.batchLinePairs || lineBatchFull) &&
            this.gpu.drawBuffer.hasElements) this.finishPrimBatch();
        if (primitiveType !== PrimitiveType.KeepPrevious) this.continuation.reset(primitiveType);
        if (vertexCount <= 0) return PrimAction.NOTHING;

        const stats = this.stats;
        const vertexSize = vertexInfo.size * vertexInfo.realMorphingVertexCount;
        const vertexAddress = state.vertexAddress;
        const hasIndices = (vertexInfo.index != IndexEnum.Void);
        if (primitiveType === PrimitiveType.KeepPrevious) return this.continuePrimitive(vertexInfo, vertexCount, vertexSize);

        if (hasIndices) {
			stats.indexCount++;
		} else {
			stats.nonIndexCount++;
		}

		if (!joinStrip) this.primBatchPrimitiveType = batchType;
        this.batchLinePairs = batchLines;
		
		//if (vertexState.realWeightCount > 0) debugger;
		
		switch (primitiveType) {
			case PrimitiveType.Triangles: stats.trianglePrimCount++; break;
			case PrimitiveType.TriangleStrip: stats.triangleStripPrimCountalue++; break;
			case PrimitiveType.Sprites: stats.spritePrimCount++; break;
			default: stats.otherPrimCount++; break;
		}

        const drawType = batchLines ? PrimDrawType.BATCH_DRAW : DRAW_TYPE_CONV[primitiveType];
        if (batchLines && !this.gpu.drawBuffer.hasElements) this.gpu.trackRenderTargets(state.data, PrimitiveType.Lines);

        if (primitiveType === PrimitiveType.Sprites && (vertexCount === 2 || isTileReduction(state)) && !tile && this.gpu.canCopyVramStrip) {
            const vertices = queued ?? copyVramStrip(this.memory, state, vertexInfo, this.gpu.fastReductionScale, vertexCount);
            if (vertices) {
                this.continuation.remember(vertexInfo, vertices, vertexSize, vertexCount);
                state.vertexAddress += vertices.length;
                stats.vertexCount += vertexCount;
                return PrimAction.NOTHING;
            }
        }
        if (tile) {
            // A neighbouring PRIM has its own bounds and must be checked separately.
            if (primitiveType === PrimitiveType.Sprites) this.gpu.drawBuffer.addSpriteVertices(tile, vertexCount, vertexInfo);
            else this.gpu.drawBuffer.addVertices(tile, vertexCount, tile.length);
            this.continuation.remember(vertexInfo, tile, vertexSize, vertexCount);
            state.vertexAddress += tile.length;
            stats.vertexCount += vertexCount;
            return PrimAction.FLUSH_PRIM;
        }

		switch (vertexInfo.index) {
			case IndexEnum.Void:
				this.primOptimizedNoIndex(primitiveType, drawType, vertexCount, vertexSize, vertexInfo, vertexAddress, joinStrip);
			break;
			case IndexEnum.Byte:
			case IndexEnum.Short:
			case IndexEnum.Word: {
                const indices = this.readPrimitiveIndices(vertexInfo.index, vertexCount);
                const vertexInput = this.readPrimitiveVertices(vertexAddress, vertexSize, vertexCount, indices);
                this.continuation.remember(vertexInfo, vertexInput, vertexSize, vertexCount, indices);
                if (batchIndexed) {
                    // Track the pending draw before the next PRIM checks for a
                    // read of this framebuffer, even if the state stays the same.
                    if (!this.gpu.drawBuffer.hasElements) {
                        this.gpu.trackRenderTargets(state.data, batchType);
                        this.batchTextureChecked = false;
                    }
                    this.gpu.drawBuffer.addIndexedMesh(vertexInput, vertexSize, indices, primitiveType);
                    return PrimAction.NOTHING;
                }
                if (primitiveType === PrimitiveType.Sprites) {
                    this.chargeSpriteClear(vertexInput, vertexInfo, vertexSize, vertexCount & ~1, indices);
                    this.gpu.drawBuffer.addIndexedSprites(vertexInput, indices, vertexInfo);
                } else {
                    this.gpu.drawBuffer.addIndexedVertices(vertexInput, vertexSize, indices);
                }
                return PrimAction.FLUSH_PRIM;
            }
		}

		return (drawType == PrimDrawType.SINGLE_DRAW) ? PrimAction.FLUSH_PRIM : PrimAction.NOTHING;
	}

    private continuePrimitive(format: VertexInfo, count: number, stride: number) {
        const state = this.state;
        const continuation = this.continuation;
        const address = state.vertexAddress;
        const indices = format.hasIndex ? this.readPrimitiveIndices(format.index, count) : undefined;
        if (!indices) state.vertexAddress += count * stride;
        if (continuation.type === PrimitiveType.KeepPrevious || !format.hasPosition) return PrimAction.NOTHING;
        const vertices = this.readPrimitiveVertices(address, stride, count, indices);

        const compatible = continuation.sameLayout(format) || continuation.canWidenPosition(format);
        const carried = compatible ? continuation.count : 0;
        const previousCount = compatible ? continuation.sequenceCount : 0;
        const total = carried + count;
        const packed = new Uint8Array(total * stride);
        const carriedBytes = carried * stride;
        continuation.copyTo(packed, format, stride, carried);
        if (indices) {
            for (let vertex = 0; vertex < count; vertex++) {
                const offset = indices[vertex] * stride;
                packed.set(vertices.subarray(offset, offset + stride), carriedBytes + vertex * stride);
            }
        } else {
            packed.set(vertices.subarray(0, count * stride), carriedBytes);
        }

        const primitive = continuation.type;
        continuation.remember(format, packed, stride, total, undefined, 0, previousCount + count);
        this.primBatchPrimitiveType = primitive;
        if (primitive === PrimitiveType.Sprites) {
            if (total >= 2) this.gpu.drawBuffer.addSpriteVertices(packed, total & ~1, format);
        } else {
            // A strip resumed after an odd number of vertices starts with the opposite winding.
            if (primitive === PrimitiveType.TriangleStrip && carried === 2 && (previousCount & 1)) {
                this.gpu.drawBuffer.repeatNextIndex();
            }
            this.gpu.drawBuffer.addVertices(packed, total, packed.byteLength);
        }
        this.stats.vertexCount += count;
        return PrimAction.FLUSH_PRIM;
    }

	private primOptimizedNoIndex(primitiveType: PrimitiveType, drawType: PrimDrawType, vertexCount: number,
	                             vertexSize: number, vertexInfo: VertexInfo, vertexAddress: number, joinStrip: boolean) {
        let current4 = (this.current4 - 1) | 0;
        const singleDraw = drawType === PrimDrawType.SINGLE_DRAW;
        const next = primitiveType === PrimitiveType.TriangleFan && vertexCount >= 3 && this.current4 !== this.stall4
            ? this.commandWord(this.current4) : 0;
        // Convert consecutive complete fans to a triangle list so each draw keeps its own anchor.
        const batchFans = (next >>> 24) === Op.PRIM &&
            param3(next, 16) === PrimitiveType.TriangleFan && param16(next, 0) >= 3;
        // Recheck the size and completeness of each list before joining it.
        // Check each strip's source against pending targets before reading
        // another PRIM from VRAM into the same line batch.
        const checkLineSource = this.batchLinePairs && Memory.isVramAddress(vertexAddress);
        const batchEnd4 = joinStrip || checkLineSource || (singleDraw && !batchFans) ? this.current4 : this.stall4;
        if (batchFans) this.primBatchPrimitiveType = PrimitiveType.Triangles;
        let batchPrimCount = this.batchPrimCount | 0;
        const drawBuffer = this.gpu.drawBuffer;
        const reverse = this.batchCull !== undefined && this.state.culling.enabled &&
            this.batchCull !== this.state.culling.direction;
        // The list runner has already fetched this PRIM. Use its count even
        // if the CPU writes to the command word while the GE is executing it.
        let vertex2Count = vertexCount;
        let totalVertexCount = 0;
		let lastVertexCount = 0;
		let lastSprites: Uint8Array | undefined;
        const isSprite = (primitiveType == PrimitiveType.Sprites);
        primitiveType |= 0;
		vertexSize |= 0;
		while (batchEnd4 === 0 || current4 !== batchEnd4) {
			lastVertexCount = vertex2Count;
			if (isSprite) {
				const address = vertexAddress + totalVertexCount * vertexSize;
				lastSprites = this.readPrimitiveVertices(address, vertexSize, vertex2Count);
				const pairedCount = vertex2Count & ~1;
				if (pairedCount > 0) {
					this.chargeSpriteClear(lastSprites, vertexInfo, vertexSize, pairedCount);
					drawBuffer.addSpriteVertices(lastSprites, pairedCount, vertexInfo);
				}
			} else if (batchFans) {
				drawBuffer.addTriangleFanIndices(vertex2Count);
            } else if (this.batchLinePairs) {
                drawBuffer.addLineStripIndices(vertex2Count);
			} else if (joinStrip) {
				for (let i = 0; i < vertex2Count; i += 3) {
					drawBuffer.addVerticesIndices(3, reverse);
				}
			} else {
				drawBuffer.addVerticesIndices(vertex2Count,
					drawType === PrimDrawType.BATCH_DRAW_DEGENERATE && batchPrimCount > 0 ? reverse : undefined);
			}
			totalVertexCount += vertex2Count;
			current4++;
			batchPrimCount++;
            if (batchEnd4 && current4 === batchEnd4) break;
            const following = this.commandWord(current4);
            if (following >>> 24 !== Op.PRIM || param3(following, 16) !== primitiveType) break;
            vertex2Count = param16(following, 0);
            if (batchFans && vertex2Count < 3) break;
            if (this.batchLinePairs && (vertex2Count < 2 ||
                drawBuffer.batchIndexCount + (vertex2Count - 1) * 2 > lineStripBatchSegments * 2)) break;
		}

		this.stats.vertexCount += totalVertexCount;
		const totalVerticesSize = totalVertexCount * vertexSize;
		const lastOffset = (totalVertexCount - lastVertexCount) * vertexSize;
		const vertices = lastSprites ?? this.readPrimitiveVertices(vertexAddress, vertexSize, totalVertexCount);
		this.continuation.remember(vertexInfo, vertices, vertexSize, lastVertexCount, undefined, lastSprites ? 0 : lastOffset);
		if (!isSprite) drawBuffer.addVerticesData(vertices, totalVerticesSize);
		this.state.vertexAddress += totalVerticesSize;
		this.batchPrimCount = batchPrimCount;
		this.current4 = current4;
	}

    private chargeSpriteClear(vertices: Uint8Array, format: VertexInfo, stride: number, count: number, indices?: ArrayLike<number>) {
        const clear = this.state.data[Op.CLEAR];
        if (!this.clock || !(clear & 1) || !format.transform2D || !format.hasPosition) return;
        const color = (clear & 0x300) !== 0;
        const depth = (clear & 0x400) !== 0;
        const scissor = this.state.clipPlane;
        const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
        let pixels = 0;
        for (let i = 0; i < count; i += 2) {
            const first = (indices ? indices[i] : i) * stride + format.positionOffset;
            const second = (indices ? indices[i + 1] : i + 1) * stride + format.positionOffset;
            if (Math.max(first, second) + format.positionSize * 2 > data.byteLength) continue;
            const x0 = readVertexComponent(data, first, format.position);
            const y0 = readVertexComponent(data, first + format.positionSize, format.position);
            const x1 = readVertexComponent(data, second, format.position);
            const y1 = readVertexComponent(data, second + format.positionSize, format.position);
            const width = Math.min(scissor.right + 1, Math.max(x0, x1)) - Math.max(scissor.left, Math.min(x0, x1));
            const height = Math.min(scissor.bottom + 1, Math.max(y0, y1)) - Math.max(scissor.top, Math.min(y0, y1));
            pixels += Math.max(0, width) * Math.max(0, height);
        }
        if (pixels > 0) {
            const cyclesPerPixel = Number(color) + (depth ? 0.6 : 0);
            this.operationDeadline = Math.max(this.operationDeadline, this.clock.microseconds) + pixels * cyclesPerPixel / 222;
        }
    }

	private drawImmediate(parameter: number) {
		const state = this.state;
		const draw = this.immediate.add(state, parameter);
		if (!draw) return 0;
		const {primitive, flags, bytes, count} = draw;
		const overrides: Array<[Op, number]> = [
			[Op.VERTEXTYPE, immediateVertexType],
			[Op.ANTIALIASENABLE, Number((flags & ImmediateFlags.Antialias) !== 0)],
			[Op.SHADEMODE, Number((flags & ImmediateFlags.Gouraud) !== 0)],
			[Op.CULLFACEENABLE, Number((flags & ImmediateFlags.Cull) !== 0)],
			[Op.CULL, Number((flags & ImmediateFlags.CullFace) !== 0)],
			[Op.TEXTUREMAPENABLE, Number((flags & ImmediateFlags.Texture) !== 0)],
			[Op.FOGENABLE, Number((flags & ImmediateFlags.Fog) !== 0)],
			[Op.DITHERENABLE, Number((flags & ImmediateFlags.Dither) !== 0)],
		];
		const buffer = this.gpu.drawBuffer;
		buffer.addVerticesData(bytes, bytes.length);
		if (primitive === PrimitiveType.Sprites) buffer.addVerticesIndicesSprite(2);
		else buffer.addVerticesIndices(count);
		const previous = overrides.map(([op]) => state.data[op]);
		try {
			for (const [op, value] of overrides) state.data[op] = value;
			const batch = buffer.createBatch(state, primitive);
			batch.immediate = true;
			batch.immediateColorPlane = draw.colorPlane;
			this.gpu.queueBatch(batch);
		} finally {
			overrides.forEach(([op], index) => { state.data[op] = previous[index]; });
		}
		this.stats.vertexCount += count;
		this.stats.batchCount++;
		return 1;
	}

	private drawPatch(p: number, spline: boolean) {
		const uCount = param8(p, 0), vCount = param8(p, 8);
		const count = uCount * vCount;
		const state = this.state;
		const format = this.vertexInfo.setState(state);
		const vertexAddress = state.vertexAddress;
		if (!format.hasPosition || !this.memory.isValidAddress(vertexAddress)) return;

		let indices: Uint8Array | Uint16Array | undefined;
		let vertexCount = count;
		if (format.hasIndex) {
			const indexAddress = state.indexAddress;
			if (!this.memory.isValidAddress(indexAddress) ||
				this.memory.availableAfterAddress(indexAddress) < count * (1 << (format.index - 1))) return;
			indices = this.readPrimitiveIndices(format.index, count);
			vertexCount = 0;
			for (const index of indices) vertexCount = Math.max(vertexCount, index + 1);
		}
		if (uCount < 4 || vCount < 4) return;
		const vertexBytes = vertexCount * format.size * format.realMorphingVertexCount;
		if (this.memory.availableAfterAddress(vertexAddress) < vertexBytes) return;
		const input = this.memory.readGeBytes(vertexAddress, vertexBytes);
		if (!indices) state.vertexAddress += vertexBytes;

		// Share derived geometry across lists without serializing it in save states.
		let patches = patchBuffers.get(this.gpu);
		if (!patches) patchBuffers.set(this.gpu, patches = new PatchBuffer());
		const edges = spline ? {uEdges: (p >>> 16) & 3, vEdges: (p >>> 18) & 3} : undefined;
		const patch = patches.tessellate(state, format, input, uCount, vCount, indices, edges);
		this.gpu.drawBuffer.addVerticesData(patch.vertices, patch.vertices.length);
		this.gpu.drawBuffer.addVerticesIndicesList(patch.elements);
		// Texture capture inspects the tessellated vertices as the batch is built.
		const controlVertexType = state.data[Op.VERTEXTYPE];
		let batch: OptimizedBatch;
		state.data[Op.VERTEXTYPE] = patch.vertexType;
		try {
			batch = this.gpu.drawBuffer.createBatch(state, patch.primitive);
		} finally {
			state.data[Op.VERTEXTYPE] = controlVertexType;
		}
		batch.patchBounds = patch.bounds;
		this.gpu.queueBatch(batch);
		if (dumpFrameCommands) dumpFrameCommandsList.push(`<BATCH:${batch.indexCount}>`);
		this.stats.vertexCount += count;
		this.stats.batchCount++;
	}

	runUntilStall() {
		if (this.finishAwaitingRender && this.pendingFinish && this.gpu.pollRenderCompletion()) {
			this.raiseFinish(this.pendingFinish);
			return;
		}
		if (this.finishTimer && this.pendingFinish && this.clock && this.clock.microseconds >= this.operationDeadline) {
			this.raiseFinish(this.pendingFinish);
			return;
		}
		this.started = true;
		this.interrupted = false;
		if (this.context && !this.contextSaved) {
			this.state.saveContext(this.context);
			this.contextSaved = true;
		}
		this.state.baseOffset = this.offset;
		if (!this.hasMoreInstructions) {
			if (this.isStalled && !this.completed) this.status = DisplayListStatus.Stalling;
			return;
		}
		this.status = DisplayListStatus.Drawing;
		while (this.hasMoreInstructions) this.runUntilStallInner();
		if (!this.completed) this.offset = this.state.baseOffset;
		if (this.pendingSignals.size !== 0) this.gpu.interrupts.execute(null);
    }

    updateStall(stall: number) {
        this.submittedWords = undefined;
        this.stall4 = (stall & Memory.MASK) >>> 2;
        // While a legacy SUSPEND handler runs, the firmware updates only its saved stall address.
        if (!this.suspendedForOldSdk) this.activeStall4 = this.stall4;
        this.runner.schedule();
    }

	start(context: Stream | null, paused: boolean) {
        this.submittedWords = undefined;
		this.continuation.reset();
		this.immediate.reset();
		this.boundsVisible = false;
		this.context = context;
		this.contextSaved = false;
		this.offset = 0;
		this.activeStall4 = this.stall4;
		this.callstack.length = 0;
		this.pauseSignal = null;
		this.syncSignal = false;
		this.invalidSignal = false;
		this.started = false;
		this.interrupted = false;
		this.operationDeadline = 0;
		this.status = paused ? DisplayListStatus.Paused : DisplayListStatus.Queued;
        this.valid = true;
        this.completed = false;

        this.runner.schedule();
    }

    waitForCompletion() {
        return this.completed ? 0 : this.completion;
    }
}

class PspGpuListRunner {
    private lists: PspGpuList[] = [];
	private runningLists: PspGpuList[] = [];
	private pausedHeadStall4 = 0;
	private nextListIndex = 0;
	private drawWait?: Signal1<number | Error>;
	private scheduled = false;
	private processing = false;
	readonly state = new GpuState();

	constructor(private memory: Memory, private stats: GpuStats, private gpu: PspGpu, clock?: EmulatedClock) {
        for (let n = 0; n < displayListCount; n++) {
            this.lists.push(new PspGpuList(displayListIdBase + n, stats, memory, this, gpu, this.state, clock));
        }
    }
	
    allocate(head: boolean, stall4: number) {
        let list: PspGpuList | undefined;
        for (let offset = 0; offset < displayListCount; offset++) {
            const candidate = this.lists[(this.nextListIndex + offset) % displayListCount];
            if (!candidate.valid) {
                list = candidate;
                break;
            }
            if (candidate.completed) list = candidate;
        }
        if (!list) return;
        this.nextListIndex = (list.id - displayListIdBase + 1) % displayListCount;
        if (head) {
            const previous = this.current;
            if (previous) previous.status = DisplayListStatus.Queued;
            // Inserting another paused head without a stall address leaves the GE stall register in place.
            if (stall4 !== 0) this.pausedHeadStall4 = stall4;
            this.runningLists.unshift(list);
        } else {
            this.runningLists.push(list);
        }
        return list;
    }

    getById(id: number) {
        const list = this.lists[id - displayListIdBase];
        return list?.valid ? list : undefined;
    }

	get current() { return this.runningLists[0]; }
	get hasQueuedLists() { return this.runningLists.length > 1; }

    captureIdleLists(): Pick<IdleGeState, 'nextList' | 'lists'> {
        return {nextList: this.nextListIndex,
            lists: this.lists.map(({valid, completed, status}) => ({valid, completed, status}))};
    }

    restoreIdleLists({nextList, lists}: Pick<IdleGeState, 'nextList' | 'lists'>) {
        if (this.current || lists.length !== this.lists.length) throw new Error('Expected an idle GE list queue.');
        this.nextListIndex = nextList;
        for (const [index, list] of lists.entries()) Object.assign(this.lists[index], list);
    }

    isHostOnlyDraw(result: unknown) {
        return this.drawWait !== undefined && result === this.drawWait && !this.hasQueuedLists && this.current?.hostOnlyFinish === true;
    }

	get isStalled() {
		const list = this.current;
		return list && !list.interrupted && (list.isStalled ||
			(list.status === DisplayListStatus.Paused && this.pausedHeadStall4 !== 0 && list.current4 === this.pausedHeadStall4));
	}

	hasDuplicate(start4: number, stackAddress: number) {
        // FINISH has consumed all commands. Delivery latency must not prevent
        // the next vblank from queuing the same buffer. Keep the old list linked
        // for its callback, which again counts as busy once the CPU enters it.
        return this.runningLists.some(list => (list.start4 === start4 ||
            (stackAddress !== 0 && list.started && list.stackAddress === stackAddress)) && !list.canReuseCommandBuffer);
	}

	schedule() {
		if (this.scheduled) return;
		this.scheduled = true;
		Microtask.queue(() => {
			this.scheduled = false;
			this.runPending();
		});
	}

	runPending() {
		if (this.processing) return;
		this.processing = true;
		try {
			while (this.runningLists.length) {
				const list = this.runningLists[0];
				if (list.status === DisplayListStatus.Paused) break;
				this.pausedHeadStall4 = 0;
				list.runUntilStall();
				if (list.valid && !list.completed) break;
			}
		} finally {
			this.processing = false;
		}
	}

    dequeue(id: number) {
        this.runPending();
        const list = this.getById(id);
        if (!list) return SceKernelErrors.ERROR_INVALID_ID;
        if (list.started || list.completed) return SceKernelErrors.ERROR_BUSY;
        list.complete();
        list.invalidate();
        this.schedule();
        return 0;
    }

    deallocate(list: PspGpuList) {
        this.runningLists.remove(list);
        const wait = this.drawWait;
        if (this.current || !wait) return;
        this.drawWait = undefined;
        const complete = (result: number | Error) => wait.dispatch(result);
        let result: number | PromiseFast<number>;
        try {
            result = this.gpu.finishDrawSync();
        } catch (error) {
            complete(error as Error);
            return;
        }
        if (typeof result === 'number') complete(result);
        else result.thenFast(complete, complete);
	}

	reset() {
		for (const list of this.lists) list.invalidate();
		// GE waiters survive a break and are released when the queue or slot completes again.
		this.runningLists.length = 0;
		this.pausedHeadStall4 = 0;
		this.nextListIndex = 0;
	}

	peek() {
		return this.current?.status ?? DisplayListStatus.Completed;
	}

	waitForCompletion() {
		if (!this.current) {
			for (const list of this.lists) {
				if (list.completed) list.invalidate();
			}
			return this.gpu.finishDrawSync();
		}
		return this.drawWait ??= new Signal1<number | Error>();
    }
}

export class PspGpuCallback {
	constructor(public cpuState: CpuState | null, public signalFunction: number, public signalArgument: number, public finishFunction: number, public finishArgument: number) {
	}
}

export interface IdleGeState {
    registers: Uint32Array;
    palette: Uint8Array;
    baseOffset: number;
    vertexAddress: number;
    indexAddress: number;
    nextList: number;
    lists: {valid: boolean; completed: boolean; status: DisplayListStatus}[];
}

// Index each memory region only on its first upload. The derived lists
// must not keep finished submissions alive or become part of a save state.
type TextureBatchIndex = {indexed: number, candidates: OptimizedBatch[]};
const vramTextureBatches = new WeakMap<OptimizedBatch[], TextureBatchIndex>();
const ramTextureBatches = new WeakMap<OptimizedBatch[], TextureBatchIndex>();

interface ClutSpriteRun {
    address: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    channels: number;
    count: number;
}
const clutSpriteRuns = new WeakMap<OptimizedBatch[], ClutSpriteRun>();
const patchBuffers = new WeakMap<PspGpu, PatchBuffer>();

export class PspGpu implements Component {
    private static readonly prepareInterrupt = registerStateCallback('gpu.prepareInterrupt', (pc: number, state: CpuState) => state.setGPR(6, pc));
    private static readonly interruptEntered = registerStateCallback('gpu.interruptEntered', (
        {gpu, id, callback, handler, onEnter}: {gpu: PspGpu, id: number, callback: PspGpuCallback | undefined,
            handler: InterruptHandler, onEnter?: () => void},
    ) => {
        if (gpu.getCallback(id) !== callback) handler.address = 0;
        onEnter?.();
    });
    private static readonly delayDraw = registerStateCallback('gpu.delayDraw', ({gpu, drawDelay}: {gpu: PspGpu, drawDelay: number}) => {
        const clock = gpu.clock;
        const delay = Math.max(drawDelay, gpu.remainingBoundingWork);
        return clock && delay > 0 ? new PromiseFast<void>(resolve => clock.schedule(delay, resolve)) : PromiseFast.resolve();
    });
    private static readonly waitForUnfreeze = registerStateCallback('gpu.waitForUnfreeze', (gpu: PspGpu) => gpu.freezing.waitUntilValueAsync(false));
    private static readonly drawResult = registerStateCallback('gpu.drawResult', (_unused: undefined) => 0);
    private static readonly clearDrawCompletion = registerStateCallback('gpu.clearDrawCompletion', (
        {gpu, completion}: {gpu: PspGpu, completion: PromiseFast<number>},
    ) => {
        if (gpu.drawCompletion === completion) gpu.drawCompletion = undefined;
        if (gpu.hostOnlyDraw === completion) gpu.hostOnlyDraw = undefined;
    });

    readonly drawBuffer: OptimizedDrawBuffer;
    // Minimum guest time for a draw submission to finish when the host already rendered it.
    private static readonly DRAW_SYNC_US = 6;
    private drawCompletion?: PromiseFast<number>;
    private hostOnlyDraw?: PromiseFast<number>;

    isHostOnlySync(result: unknown) {
        return (this.hostOnlyDraw !== undefined && result === this.hostOnlyDraw) ||
            (!this.freezing.value && this.remainingBoundingWork <= 0 && this.listRunner.isHostOnlyDraw(result));
    }
    private boundingDeadline = 0;
	private listRunner: PspGpuListRunner;
    private static readonly callbackCount = 16;
    callbacks: Map<number, PspGpuCallback> | UidCollection<PspGpuCallback> = new Map();
	private vblankSubscription?: Cancelable;

	constructor(protected readonly memory: Memory, private display: IPspDisplay, readonly interrupts: InterruptManager, public stats: GpuStats,
	            private clock?: EmulatedClock) {
        this.drawBuffer = new OptimizedDrawBuffer(memory);
		this.listRunner = new PspGpuListRunner(memory, this.stats, this, clock);
    }

    makeInterrupt(id: number, token: number, pc: number, finish: boolean, onEnter?: () => void) {
        const callback = this.getCallback(id);
        const handler = new InterruptHandler(id, PspInterrupts.PSP_GE_INT);
        handler.enabled = true;
        if (callback) {
            handler.cpuState = callback.cpuState;
            handler.address = finish ? callback.finishFunction : callback.signalFunction;
            handler.firstArgument = token;
            handler.argument = finish ? callback.finishArgument : callback.signalArgument;
            handler.prepare = PspGpu.prepareInterrupt(pc);
        }
        handler.onEnter = PspGpu.interruptEntered({gpu: this, id, callback, handler, onEnter});
        return handler;
    }

    protected getCallback(id: number): PspGpuCallback | undefined { return this.callbacks.get(id); }
    private callbackSlots() {
        // Keep IDs already held by the guest when loading an older save state.
        if (this.callbacks instanceof UidCollection) this.callbacks = new Map(this.callbacks.entries());
        return this.callbacks;
    }

    setCallback(callback: PspGpuCallback) {
        const slots = this.callbackSlots();
        // Lists can name slot zero directly, including SIGNAL PAUSE handlers.
        for (let id = 0; id < PspGpu.callbackCount; id++) {
            if (slots.has(id)) continue;
            slots.set(id, callback);
            return id;
        }
        return SceKernelErrors.ERROR_OUT_OF_MEMORY;
    }

    unsetCallback(id: number) {
        if (id < 0 || id >= PspGpu.callbackCount) return SceKernelErrors.ERROR_INVALID_ID;
        this.callbackSlots().delete(id);
        return 0;
    }

    get canDeferVramStores() {
        // A completed list cannot issue more reads. Queued lists wait for
        // the FINISH callback to return and publish any CPU writes.
        const list = this.listRunner.current;
        if (list && list.status !== DisplayListStatus.Completed) return false;
        return !this.renderPending && !this.batches.length && this.remainingBoundingWork <= 0;
    }

    get fastReductionScale() {
        const renderer = this.drawBuffer.renderer;
        return renderer?.enableBilinear && renderer.enableColors !== false ? renderer.fastTextureScale : 0;
    }

    get canCopyVramStrip() {
        return !this.batches.length && !this.drawBuffer.hasElements && this.drawBuffer.renderer?.fastTextureScale &&
            !this.renderPending;
    }

    get isIdle() {
        return !this.listRunner.current && this.canDeferVramStores;
    }

    captureIdleState(): IdleGeState | undefined {
        if (!this.isIdle) return;
        return {...this.listRunner.captureIdleLists(), registers: this.state.readData(), palette: this.state.texture.clut.snapshot.slice(),
            baseOffset: this.state.baseOffset, vertexAddress: this.state.vertexAddress, indexAddress: this.state.indexAddress};
    }

    restoreIdleState(state: IdleGeState) {
        this.listRunner.restoreIdleLists(state);
        this.state.writeData(state.registers);
        this.state.texture.clut.restore(state.palette);
        this.state.baseOffset = state.baseOffset;
        this.state.vertexAddress = state.vertexAddress;
        this.state.indexAddress = state.indexAddress;
    }
	
	dumpCommands() {
		dumpFrameCommands = true;
	}

	get state() { return this.listRunner.state; }
    get currentList() { return this.listRunner.current; }
    get requiresGuestProgress() { return this.listRunner.current?.requiresGuestProgress ?? false; }

	dequeueList(id: number) { return this.listRunner.dequeue(id); }

	getStack(index: number, destination: Stream | null) {
		return this.listRunner.current?.getStack(index, destination) ?? 0;
	}

	breakLists(mode: number) {
		this.listRunner.runPending();
		const list = this.listRunner.current;
		if (!list) return SceKernelErrors.ERROR_ALREADY;
		if (mode === 1) {
			this.listRunner.reset();
			return 0;
		}
		if (list.syncStatus === DisplayListStatus.Paused) return SceKernelErrors.ERROR_BUSY;
        list.setSubmittedWords();
		list.start4 = list.current4;
		list.interrupted = true;
		list.status = DisplayListStatus.Paused;
		return list.id;
	}

	continueList(compiledSdkVersion: number) {
		const list = this.listRunner.current;
		if (!list) return 0;
		if (list.status !== DisplayListStatus.Paused) {
			return compiledSdkVersion >= 0x02000000 ? SceKernelErrors.ERROR_ALREADY : -1;
		}
		if (list.awaitingPauseFinish) return SceKernelErrors.ERROR_BUSY;
		list.status = DisplayListStatus.Queued;
		this.listRunner.runPending();
		return 0;
	}

	saveContext(context: Stream | null) {
		this.listRunner.runPending();
		if (this.listRunner.current?.busyDrawing) return -1;
		if (!context || context.available < GpuState.contextSize) return SceKernelErrors.ERROR_INVALID_POINTER;
		this.state.saveContext(context);
		return 0;
	}

	restoreContext(context: Stream | null) {
		this.listRunner.runPending();
		if (this.listRunner.current?.busyDrawing) return SceKernelErrors.ERROR_BUSY;
		if (!context || context.available < GpuState.contextSize) return SceKernelErrors.ERROR_INVALID_POINTER;
		this.state.restoreContext(context);
		return 0;
	}

	register() {
        this.vblankSubscription = this.display.vblank.add(() => {
            if (this.freezing.value) this.clearBatches();
            // A stalled display list may contain only part of the frame.
            else if (this.listRunner.peek() === DisplayListStatus.Completed) this.presentBatches();
        });
    }

    unregister() {
		this.vblankSubscription?.cancel();
		this.listRunner.reset();
		this.clearBatches();
		this.onDrawBatches.clear();
    }

	listEnqueue(start: number, stall: number, callbackId: number, argsPtr: Stream | null, head = false, compiledSdkVersion = 0, defer = false) {
        if (((start | stall) & 3) || !start) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        const runner = this.listRunner;
        const args = argsPtr && argsPtr.available >= 8 ? argsPtr.slice() : null;
        const size = args?.readUInt32() ?? 0;
        const contextAddress = args?.readUInt32() ?? 0;
        let stackAddress = 0;
        if (args && size >= 16) {
            if (args.available < 8) return SceKernelErrors.ERROR_INVALID_POINTER;
            if (args.readUInt32() >= 256) return SceKernelErrors.ERROR_INVALID_SIZE;
            stackAddress = args.readUInt32();
        }
        // A running list with no stall can reach its callbacks before another list is queued.
        if (head || compiledSdkVersion >= 0x02000000 || runner.current?.stall4 === 0) runner.runPending();
        if (head && runner.current && runner.current.status !== DisplayListStatus.Paused) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        const start4 = (start & Memory.MASK) >>> 2;
        if (compiledSdkVersion >= 0x02000000 && runner.hasDuplicate(start4, stackAddress)) {
            return SceKernelErrors.ERROR_BUSY;
        }
        const context = this.memory.getPointerStream(contextAddress);
        const stall4 = (stall & Memory.MASK) >>> 2;
        const list = runner.allocate(head, stall4);
        if (!list) return SceKernelErrors.ERROR_OUT_OF_MEMORY;
        list.start4 = list.current4 = start4;
        list.compiledSdkVersion = compiledSdkVersion;
        list.stall4 = stall4;
        list.stackAddress = stackAddress;
		list.callbackId = callbackId;
        list.start(context && context.available >= GpuState.contextSize ? context : null, head);
        if (!defer && runner.current === list && !head) runner.runPending();
        return list.id;
    }

    listSync(displayListId: number, syncType: SyncType, waitError = 0) {
        //console.log('listSync');
		//overlay.update();
        const list = this.listRunner.getById(displayListId);
        if (!list) return SceKernelErrors.ERROR_INVALID_ID;
        if (syncType !== SyncType.Peek && syncType !== SyncType.WaitForCompletion) return SceKernelErrors.ERROR_INVALID_MODE;
        if (syncType === SyncType.WaitForCompletion && waitError) return waitError;
        this.listRunner.runPending();
        return syncType === SyncType.Peek ? list.syncStatus : list.waitForCompletion();
		//return 0;
    }

    advanceLists() { this.listRunner.runPending(); }

    updateStallAddr(displayListId: number, stall: number, defer = false) {
        this.listRunner.runPending();
        return this.setListStall(this.listRunner.getById(displayListId), stall, defer);
    }

    updateCurrentStallAddr(stall: number) {
        this.listRunner.runPending();
        return this.setListStall(this.listRunner.current, stall, false);
    }

    private setListStall(list: PspGpuList | undefined, stall: number, defer: boolean) {
        if (!list) return SceKernelErrors.ERROR_INVALID_ID;
        if (list.status === DisplayListStatus.Completed) return SceKernelErrors.ERROR_ALREADY;
        list.updateStall(stall);
        // The GE can advance and raise its interrupt before the CPU schedules another thread.
        if (!defer) this.listRunner.runPending();
        return 0;
    }
	
    beforeListEnd(_list: PspGpuList) { }

	textureFlush(state:GpuState) {
	}
	
	textureSync(state:GpuState) {
	}
	
	private batches: OptimizedBatch[] = [];
	// A numeric end covers the full range, including depth and mixed pitches.
	private readonly colorTargets = new Map<number, number | {end: number; pitch: number; rowBytes: number}>();
	private targetStart = Memory.DEFAULT_FRAME_ADDRESS;
	private targetEnd = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE;
    private readonly trackedTargetRegisters = new Uint32Array(15);
    private trackedTargetSprite = -1;
    private trackedTargetTranslation = -1;

	private overlapsRenderTarget(start: number, end: number, reading = false, readPitch = 0, readRowBytes = 0) {
		// Most mip levels sit entirely above the pending color and depth buffers.
		// Check mapped addresses here so VRAM mirrors still hit their physical rows.
		if (start >= this.targetEnd || end <= this.targetStart) return false;
		for (const [address, target] of this.colorTargets) {
			const targetEnd = typeof target === 'number' ? target : target.end;
			if (address >= end || start >= targetEnd) continue;
			// A palette or narrow linear texture can live in the padding of
			// a render target. Matching pitches keep every read in that padding.
			if (reading && typeof target !== 'number') {
				const x = (start - address) % target.pitch;
				const bytes = readPitch === target.pitch ? readRowBytes : end - start;
				if (x >= target.rowBytes && x + bytes <= target.pitch) continue;
			}
			return true;
		}
		return false;
	}

	readsRenderTarget(address: number, size: number, readPitch = 0, readRowBytes = 0) {
		if (!this.colorTargets.size || !size || !Memory.isVramAddress(address)) return false;
		const offset = address & (Memory.EDRAM_SIZE - 1);
		if (offset + size > Memory.EDRAM_SIZE) return true;
		const range = this.memory.vramMappedRange(address, size);
		// Swizzled eDRAM mirrors do not preserve linear row offsets.
		return this.overlapsRenderTarget(range.start, range.start + range.size, true,
			address & Memory.EDRAM_SIZE ? 0 : readPitch, readRowBytes);
	}

    // A nearest in-place channel lookup needs only the matching byte at
    // the same pixel. Keep successive disjoint tiles in one submission,
    // including multiple independent channels of the same rectangle.
    independentClutSprite(state: GpuState) {
        const scale = this.drawBuffer.renderer?.fastTextureScale;
        if (!scale || scale > 4 || this.drawBuffer.hasElements || !state.isTextured ||
            state.drawPixelFormat !== PixelFormat.RGBA_8888 || state.frameBuffer.width !== 512) return;
        const data = state.data, texture = state.texture, mip = texture.mipmap;
        const address = Memory.DEFAULT_FRAME_ADDRESS + (state.frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
        if (mip.address !== address || mip.rowStride !== 512 || mip.textureWidth !== 512 || mip.textureHeight !== 512 ||
            texture.swizzled || texture.mipmapMaxLevel || texture.filterMinification || texture.filterMagnification ||
            data[Op.VERTEXTYPE] !== 0x800102 || data[Op.TFUNC] !== 0x103 || data[Op.PMSKA] !== 255 ||
            state.depthTest.enabled || state.stencil.enabled || state.blending.enabled || state.logicOp.enabled) return;
        const shift = texture.clut.shift;
        if (shift > 16 || (shift & 7) || data[Op.PMSKC] !== (0xffffff ^ (255 << shift))) return;
        const prev = clutSpriteRuns.get(this.batches);
        if (this.batches.length && (!prev || prev.count !== this.batches.length || prev.address !== address ||
            prev.count >= 64)) return;
        const ptr = state.vertexAddress;
        if (Memory.isVramAddress(ptr) || !this.memory.isValidAddress(ptr) || this.memory.availableAfterAddress(ptr) < 20) return;
        // Draw the same unindexed pair we validated, even with concurrent CPU writes.
        const vertices = this.memory.readGeBytes(ptr, 20).slice();
        const [u,v,left,top,,u2,v2,right,bottom] = new Uint16Array(vertices.buffer);
        if (left !== u || top !== v || right !== u2 || bottom !== v2 ||
            left >= right || top >= bottom || right > 512 || bottom > 512 ||
            address + bottom * 512 * 4 > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
        let channels = 1 << shift;
        if (prev) {
            if (top !== prev.top || bottom !== prev.bottom) return;
            if (left < prev.right) {
                if (left !== prev.left || right !== prev.right || (channels & prev.channels)) return;
                channels |= prev.channels;
            }
        }
        return {vertices, run: {address, left, right, top, bottom, channels, count: this.batches.length + 1}};
    }

    recordClutSprite(run: ClutSpriteRun) {
        clutSpriteRuns.set(this.batches, run);
    }

	textureReadsRenderTarget(state: GpuState, forceTexture = false, footprint?: TextureFootprint) {
		if (!this.colorTargets.size || (!forceTexture && !state.isTextured)) return false;
		const texture = state.texture;
		const format = texture.pixelFormat;
		const linear = !footprint && !texture.swizzled && format <= PixelFormat.RGBA_8888;
        if (footprint?.wrappedRow !== undefined && this.readsRenderTarget(texture.mipmap.address + footprint.wrappedRow,
            PixelConverter.getSizeInBytes(format, texture.mipmap.rowStride))) return true;
		for (let level = 0; level <= texture.mipmapMaxLevel; level++) {
			const mipmap = texture.mipmaps[level];
			const narrow = linear && mipmap.sampledWidth < mipmap.rowStride;
			const pitch = narrow ? PixelConverter.getSizeInBytes(format, mipmap.rowStride) : 0;
			const rowBytes = narrow ? PixelConverter.getSizeInBytes(format, mipmap.sampledWidth) : 0;
			if (this.readsRenderTarget(mipmap.address, footprint?.bytes ?? mipmap.sizeInBytes, pitch, rowBytes)) return true;
		}
		return false;
	}

	// Only a mid-list read barrier can accept more stall updates. FINISH
	// and explicit flushes must keep the normal completion checks.
	renderBarrier(_list: PspGpuList) { return this.finishRenderTargetWrites(); }
	finishRenderTargetWrites() { return this.presentBatches() && this.renderPending; }

	transferNeedsBarrier(data: Uint32Array, command: number) {
		if (!this.batches.length) return false;
		const upload = geUploadRange(this.memory, data, command);
		if (!upload || (upload.vram && this.overlapsRenderTarget(upload.start, upload.start + upload.size))) return true;

		const cache = upload.vram ? vramTextureBatches : ramTextureBatches;
		let index = cache.get(this.batches);
		if (!index) {
			index = {indexed: 0, candidates: []};
			cache.set(this.batches, index);
		}
		if (index.indexed < this.batches.length) {
			const region = this.memory.physicalViewRange(upload.base, upload.capacity);
			const live = (view: Uint8Array | null) => view && view.buffer === region.buffer &&
				view.byteOffset < region.end && view.byteOffset + view.byteLength > region.start;
			while (index.indexed < this.batches.length) {
				const batch = this.batches[index.indexed++];
				if (live(batch.textureData) || batch.mipmapData?.some(live)) index.candidates.push(batch);
			}
		}
		if (!index.candidates.length) return false;
		// A glyph can be uploaded one row at a time into the same scratch
		// texture. Once copied, its old bytes cannot be overwritten again.
		const range = this.memory.physicalViewRange(upload.start, upload.size);
		const copies = new Map<number, Uint8Array>();
		let kept = 0;
		for (const batch of index.candidates) {
			batch.snapshotUploadedTexture(range, copies);
			if (batch.textureData?.buffer === range.buffer || batch.mipmapData) index.candidates[kept++] = batch;
		}
		index.candidates.length = kept;
		return false;
	}

	queueBatch(batch:OptimizedBatch, destination?: TextureFootprint['destination']) {
		this.batches.push(batch);
		this.trackRenderTargets(batch.stateData, batch.primType, destination);
	}

	trackRenderTargets(data: Uint32Array, primitive: PrimitiveType, destination?: TextureFootprint['destination']) {
        // Matrix and texture changes can start a new batch with the same
        // color and depth ranges. A per-draw footprint can change those ranges.
        if (destination) {
            this.trackedTargetSprite = -1;
        } else {
            const last = this.trackedTargetRegisters;
            const sprite = Number(primitive === PrimitiveType.Sprites);
            const translation = this.memory.vramTranslation;
            const tall = param10(data[Op.REGION2], 10) >= lcdHeight;
            if (this.trackedTargetSprite === sprite && this.trackedTargetTranslation === translation &&
                last[0] === data[Op.FRAMEBUFWIDTH] && last[1] === data[Op.FRAMEBUFPTR] &&
                last[2] === data[Op.PSM] && last[3] === data[Op.SCISSOR1] &&
                last[4] === data[Op.SCISSOR2] && last[5] === data[Op.REGION2] &&
                last[6] === data[Op.CLIPENABLE] && last[7] === data[Op.ZBUFWIDTH] &&
                last[8] === data[Op.ZBUFPTR] && last[9] === data[Op.ZTESTENABLE] &&
                last[10] === data[Op.ZMSK] && last[11] === data[Op.CLEAR] &&
                (!tall || (last[12] === (data[Op.VERTEXTYPE] & (1 << 23)) &&
                    last[13] === data[Op.VIEWPORTX1] && last[14] === data[Op.VIEWPORTY1]))) return;

            last[0] = data[Op.FRAMEBUFWIDTH];
            last[1] = data[Op.FRAMEBUFPTR];
            last[2] = data[Op.PSM];
            last[3] = data[Op.SCISSOR1];
            last[4] = data[Op.SCISSOR2];
            last[5] = data[Op.REGION2];
            last[6] = data[Op.CLIPENABLE];
            last[7] = data[Op.ZBUFWIDTH];
            last[8] = data[Op.ZBUFPTR];
            last[9] = data[Op.ZTESTENABLE];
            last[10] = data[Op.ZMSK];
            last[11] = data[Op.CLEAR];
            if (tall) {
                last[12] = data[Op.VERTEXTYPE] & (1 << 23);
                last[13] = data[Op.VIEWPORTX1];
                last[14] = data[Op.VIEWPORTY1];
            }
            this.trackedTargetSprite = sprite;
            this.trackedTargetTranslation = translation;
        }
		const base = Memory.DEFAULT_FRAME_ADDRESS, limit = base + Memory.EDRAM_SIZE;
		const stride = data[Op.FRAMEBUFWIDTH] & 0x7fc;
		const format = data[Op.PSM] & 0xf;
		if (stride && format <= PixelFormat.RGBA_8888) {
			const address = base + (data[Op.FRAMEBUFPTR] & (Memory.EDRAM_SIZE - 16));
            const height = renderHeight(data);
            const bounded = destination && destination.right <= stride;
			// Narrow sprites can wrap past the framebuffer pitch and touch later rows.
			const scissored = primitive !== PrimitiveType.Sprites || stride >= 512 || bounded;
			const top = scissored ? (data[Op.SCISSOR1] >>> 10) & 1023 : 0;
			const bottom = scissored ? Math.min(height, drawingEnd(data, 10) + 1,
                bounded ? destination.bottom + 1 : height) : height;
			const pitch = PixelConverter.getSizeInBytes(format, stride);
			const right = scissored ? Math.min(stride, drawingEnd(data, 0) + 1) : stride;
			this.trackRenderTarget(address + top * pitch, Math.min(limit, address + bottom * pitch),
				pitch, PixelConverter.getSizeInBytes(format, right));
		}
		const depthStride = data[Op.ZBUFWIDTH] & 0x7fc;
		const writesDepth = (data[Op.CLEAR] & 1) ? data[Op.CLEAR] & 0x400 :
			(data[Op.ZTESTENABLE] & 1) && !(data[Op.ZMSK] & 0xffff);
		if (depthStride && writesDepth) {
			const offset = data[Op.ZBUFPTR] & (Memory.EDRAM_SIZE - 16);
			const virtualAddress = base + 3 * Memory.EDRAM_SIZE + offset;
			// Depth staging stops at the inclusive draw bottom. Keep the whole
			// translated span of those rows and allow for taller render targets.
			const regionHeight = param10(data[Op.REGION2], 10) + 1;
			const height = regionHeight > 272 && regionHeight <= 512 ? regionHeight : 272;
			const rows = Math.min(height, drawingEnd(data, 10) + 1);
			const depth = this.memory.vramMappedRange(virtualAddress, Math.min(depthStride * 2 * rows, Memory.EDRAM_SIZE - offset));
			this.trackRenderTarget(depth.start, depth.start + depth.size);
		}
	}

	private trackRenderTarget(start: number, end: number, pitch = 0, rowBytes = pitch) {
		if (start >= end) return;
		this.targetStart = this.colorTargets.size ? Math.min(this.targetStart, start) : start;
		this.targetEnd = this.colorTargets.size ? Math.max(this.targetEnd, end) : end;
		const previous = this.colorTargets.get(start);
		if (rowBytes < pitch && previous === undefined) {
			this.colorTargets.set(start, {end, pitch, rowBytes});
		} else if (rowBytes < pitch && typeof previous === 'object' && previous.pitch === pitch) {
			previous.end = Math.max(end, previous.end);
			previous.rowBytes = Math.max(rowBytes, previous.rowBytes);
		} else {
			const previousEnd = typeof previous === 'object' ? previous.end : previous ?? 0;
			this.colorTargets.set(start, Math.max(end, previousEnd));
		}
	}

	private flushCommands() {
		if (!dumpFrameCommands || dumpFrameCommandsList.length == 0) return;
		console.info('-----------------------------------------------');
		dumpFrameCommands = false;
        const list: string[] = [];

        function flushBuffer() {
			if (list.length == 0) return;
			console.log(list.join(', '));
			list.length = 0;
		}
		for (let item of dumpFrameCommandsList) {
			if (item.startsWith('<BATCH')) {
				flushBuffer();
				console.warn(item);
			} else {
				list.push(item);
				if (item.startsWith('PRIM')) flushBuffer();
			}
		}
		flushBuffer();
		dumpFrameCommandsList.length = 0;
	}
	
	public onDrawBatches = new Signal2<OptimizedDrawBuffer, OptimizedBatch[]>();
	
	private wv = new WatchValue(true);
    private static readonly renderPollers = new WeakMap<PspGpu, () => void>();
    setRenderPoller(poll: () => void) { PspGpu.renderPollers.set(this, poll); }
    pollRenderCompletion() {
        const poll = PspGpu.renderPollers.get(this);
        if (!poll) return false;
        if (!this.wv.value) poll();
        return this.wv.value;
    }
    get renderPending() {
        if (!this.wv.value) this.pollRenderCompletion();
        return !this.wv.value;
    }
    waitForRender() {
        if (!this.wv.value) this.pollRenderCompletion();
        return this.wv.waitUntilValueAsync(true);
    }

	sync() {
		this.wv.value = true;
        if (this.listRunner.current) this.listRunner.schedule();
	}
	
	public freezing = new WatchValue(false);

    queueBoundingWork(vertices: number) {
        if (!this.clock) return;
        // Bounding commands process the full submitted stream even when the bounds use a smaller window.
        this.boundingDeadline = Math.max(this.boundingDeadline, this.clock.microseconds) + vertices * (22 / 222);
    }

    private get remainingBoundingWork() {
        return this.clock ? this.boundingDeadline - this.clock.microseconds : 0;
    }

	private lastTime = 0;
	materializeBatchTextures() {
		vramTextureBatches.delete(this.batches);
		ramTextureBatches.delete(this.batches);
		for (const batch of this.batches) batch.materializeTexture();
	}

	releaseBatchTextures() {
		vramTextureBatches.delete(this.batches);
		ramTextureBatches.delete(this.batches);
		for (const batch of this.batches) releaseResidentTexture(batch);
	}

	private clearBatches() {
		this.releaseBatchTextures();
		this.drawBuffer.reset();
		this.batches = [];
		this.colorTargets.clear();
        this.trackedTargetSprite = -1;
	}

	private presentBatches() {
		if (!this.batches.length) return false;
		this.flushCommands();
		const now = performance.now();
		this.stats.timePerFrame = MathUtils.interpolate(this.stats.timePerFrame, now - this.lastTime, 0.5);
		this.lastTime = now;
		this.stats.updateAndReset();
		this.wv.value = false;
		try {
			this.onDrawBatches.dispatch(this.drawBuffer, this.batches);
		} finally {
			this.clearBatches();
		}
		return true;
	}

	drawSyncDelay() {
		let pixels = 0;
		for (const {stateData, indexCount, primType} of this.batches) {
			// A small, untextured color draw can finish during sceGeDrawSync's entry overhead.
			if (!(stateData[Op.SCISSOR1] || stateData[Op.SCISSOR2]) || (stateData[Op.CLEAR] & 1) ||
				stateData[Op.TEXTUREMAPENABLE] || stateData[Op.ALPHABLENDENABLE] ||
				stateData[Op.ZTESTENABLE] || stateData[Op.STENCILTESTENABLE]) return PspGpu.DRAW_SYNC_US;
			const first = stateData[Op.SCISSOR1], last = stateData[Op.SCISSOR2];
			const width = Math.max(0, (last & 1023) - (first & 1023) + 1);
			const height = Math.max(0, ((last >>> 10) & 1023) - ((first >>> 10) & 1023) + 1);
			const primitives = primType === PrimitiveType.Sprites ? indexCount / 6 : indexCount;
			pixels += width * height * primitives;
			if (pixels > 128) return PspGpu.DRAW_SYNC_US;
		}
		return 0;
	}

	finishDrawSync(): number | PromiseFast<number> {
		try {
			const drawDelay = this.drawSyncDelay();
			const presented = this.presentBatches();
			if (presented || this.renderPending || this.remainingBoundingWork > 0) {
				const clock = this.clock;
				if (this.wv.value && !this.freezing.value && (!clock || (!drawDelay && this.remainingBoundingWork <= 0))) {
					return this.drawCompletion ?? 0;
				}
				const ready = this.waitForRender();
				const completion = ready.thenFast(PspGpu.delayDraw({gpu: this, drawDelay}))
					.thenFast(PspGpu.waitForUnfreeze(this)).thenFast(PspGpu.drawResult(undefined));
				this.drawCompletion = completion;
                if (presented && !drawDelay && this.remainingBoundingWork <= 0 && !this.freezing.value) {
                    this.hostOnlyDraw = completion;
                }
				completion.thenFast(PspGpu.clearDrawCompletion({gpu: this, completion}));
				return completion;
			}
			if (this.drawCompletion) return this.drawCompletion;
			return this.freezing.value ? this.freezing.waitUntilValueAsync(false).thenFast(PspGpu.drawResult(undefined)) : 0;
		} catch (error) {
			const failure = error as Error;
			EmulatorUI.openMessageAsync(failure.stack || failure.message);
			throw error;
		}
	}

	drawSync(syncType: SyncType) {
		if (syncType !== SyncType.Peek && syncType !== SyncType.WaitForCompletion) return SceKernelErrors.ERROR_INVALID_MODE;
		if (syncType === SyncType.Peek) {
			this.listRunner.runPending();
			const list = this.listRunner.current;
			if (!list) {
                this.presentBatches();
                return this.renderPending || this.remainingBoundingWork > 0 ? DisplayListStatus.Drawing : DisplayListStatus.Completed;
            }
            if (list.status === DisplayListStatus.Completed && !this.listRunner.hasQueuedLists) return DisplayListStatus.Completed;
			return this.listRunner.isStalled ? DisplayListStatus.Stalling : DisplayListStatus.Drawing;
		}
		this.listRunner.runPending();
		return this.listRunner.waitForCompletion();
	}
}

const enum PrimAction {
	NOTHING = 0,
	FLUSH_PRIM = 1,
}

//overlay.update();
