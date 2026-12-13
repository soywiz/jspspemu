import "../../emu/global"

import { GpuStats } from './gpu_stats';
import { Memory } from '../memory';
import { IPspDisplay } from '../display';
import { GpuOpCodes as Op } from './gpu_opcodes';
import { GpuState, VertexInfo, ColorEnum, PrimitiveType, IndexEnum, DisplayListStatus, SyncType } from './gpu_state';
import { OptimizedDrawBuffer, OptimizedBatch } from './gpu_vertex';
import {Stream} from "../../global/stream";
import {addressToHex, Cancelable, Microtask, PromiseFast, Signal2, UidCollection, WatchValue} from "../../global/utils";
import {MathFloat, MathUtils} from "../../global/math";
import {CpuState} from "../cpu/cpu_core";
import {EmulatorUI} from "../../ui/emulator_ui";
import {Component} from "../component";
import {SceKernelErrors} from "../../hle/SceKernelErrors";

export interface CpuExecutor {
	execute(state: CpuState, address: number, gprArray: number[]): void;
}

const optimizedDrawBuffer = new OptimizedDrawBuffer();
const singleCallTest = false;

const enum PrimDrawType {
	SINGLE_DRAW = 0,
	BATCH_DRAW = 1,
	BATCH_DRAW_DEGENERATE = 2,
}

const DRAW_TYPE_CONV = [
    PrimDrawType.BATCH_DRAW, // Points = 0
    PrimDrawType.BATCH_DRAW, // Lines = 1,
    PrimDrawType.BATCH_DRAW_DEGENERATE, // LineStrip = 2,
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
function float1(p: number) { return MathFloat.reinterpretIntAsFloat(p << 8); }

let dumpFrameCommands = false;
const dumpFrameCommandsList: string[] = [];
const displayListIdBase = 0x35000000;
const displayListCount = 64;

class PspGpuList {
    start4 = 0;
    current4: number = 0
    stall4: number = 0
	callbackId: number = 0
    private context: Stream | null = null;
    private contextSaved = false;
    stackAddress = 0;
    valid = false;
    completed = false;
    started = false;
	status = DisplayListStatus.Paused;
    private promise: PromiseFast<number> | null = null;
    private promiseResolve: ((status: number) => void) | null = null;
	errorCount: number = 0;

	constructor(public id: number, public stats: GpuStats, public memory: Memory, private runner: PspGpuListRunner, public gpu: PspGpu, public cpuExecutor: CpuExecutor, public state: GpuState) {
    }

    complete() {
        if (this.context && this.contextSaved) this.state.restoreContext(this.context);
        this.context = null;
        this.completed = true;
        this.status = DisplayListStatus.Completed;
		this.runner.deallocate(this);
        this.promiseResolve?.(0);
        this.promise = null;
        this.promiseResolve = null;
    }

    invalidate() {
        this.valid = false;
        this.context = null;
    }

	callstack = new Int32Array(1024);
	callstackIndex = 0;

	primBatchPrimitiveType: number = -1;

	finishPrimBatch() {
		if (optimizedDrawBuffer.hasElements) {
			this.batchPrimCount = 0;
            const batch = optimizedDrawBuffer.createBatch(this.state, this.primBatchPrimitiveType, this.vertexInfo);
            this.gpu.queueBatch(batch);
			if (dumpFrameCommands) dumpFrameCommandsList.push(`<BATCH:${batch.indexCount}>`);
			this.primBatchPrimitiveType = -1;
			this.stats.batchCount++;
		}
	}

	batchPrimCount = 0;
	//private showOpcodes = true;
	private showOpcodes = false;
	private opcodes: string[] = [];
	finish() {
	}

	private get isStalled() {
		return this.stall4 !== 0 && this.current4 === this.stall4;
	}


    private get hasMoreInstructions() {
		return !this.completed && !this.isStalled;
		//return !this.completed && ((this.stall == 0) || (this.current < this.stall));
	}
	
	private gpuHang() {
		console.error('GPU hang!');
		debugger;
	}

	private runUntilStallInner() {
		let memory = this.memory;
		//let showOpcodes = this.showOpcodes;
		let stall4 = this.stall4;
		let state = this.state;
		let totalCommandsLocal = 0;
		let current4 = this.current4;
		let localPrimCount = 0;
		let stats = this.stats;
		//let startTime = 0;
		loop: while (stall4 === 0 || current4 !== stall4) {
			totalCommandsLocal++;
			let instructionPC4 = current4++;
			let instruction = memory.lw_2(instructionPC4);
			let op = (instruction >> 24) & 0xFF;
			let p = instruction & 0xFFFFFF;
			
			if (totalCommandsLocal >= 30000) {
				this.gpuHang();
				totalCommandsLocal = 0;
				break;
			}
			
			if (dumpFrameCommands) {
				dumpFrameCommandsList.push(`${Op[op]}:${addressToHex(p)}`);
			}

			switch (op) {
				case Op.PRIM: {
                    const rprimCount = 0;

                    this.current4 = current4;
					localPrimCount++;
					let primitiveType = <PrimitiveType>param3(p, 16);
					if (this.primBatchPrimitiveType != primitiveType) this.finishPrimBatch();
					if (this.prim(param24(p)) == PrimAction.FLUSH_PRIM) {
						this.finishPrimBatch();
					}
					current4 = this.current4;
					//stats.primCount++;
					break;
				}
				case Op.BEZIER:
					this.finishPrimBatch();
					this.bezier(param24(p));
					break;
				case Op.END:
					this.finishPrimBatch();
					this.gpu.end();
					this.complete();
					break loop;
				case Op.TFLUSH: this.gpu.textureFlush(state); this.finishPrimBatch(); break;
				case Op.TSYNC: this.gpu.textureSync(state); break;
				case Op.NOP: break;
				case Op.DUMMY: break;
				case Op.JUMP:
				case Op.CALL:
					if (op == Op.CALL) {
						this.callstack[this.callstackIndex++] = ((instructionPC4 << 2) + 4);
						this.callstack[this.callstackIndex++] = (((state.baseOffset >>> 2) & Memory.MASK));
					}
					current4 = (((this.state.baseAddress + (param24(p) & ~3))) >> 2) & Memory.MASK;
					break;
				case Op.RET:
					if (this.callstackIndex > 0 && this.callstackIndex < 1024) {
						state.baseOffset = this.callstack[--this.callstackIndex];
						current4 = ((this.callstack[--this.callstackIndex] >>> 2) & Memory.MASK);
					} else {
						console.info('gpu callstack empty or overflow');
					}
					break;
				case Op.FINISH: {
					this.finish();
					let callback = this.gpu.callbacks.get(this.callbackId);
					if (callback && callback.cpuState && callback.finishFunction) {
						this.cpuExecutor.execute(callback.cpuState, callback.finishFunction, [param24(p), callback.finishArgument]);
					}
					break;
				}
				case Op.SIGNAL: console.warn('Not implemented: GPU SIGNAL'); break;
				
				//case Op.PROJMATRIXNUMBER: console.log(state.projectionMatrix); break;
				case Op.PROJMATRIXDATA: state.writeFloat(Op.PROJMATRIXNUMBER, Op.MAT_PROJ, float1(p)); break;
				case Op.VIEWMATRIXDATA: state.writeFloat(Op.VIEWMATRIXNUMBER, Op.MAT_VIEW, float1(p)); break;
				case Op.WORLDMATRIXDATA: state.writeFloat(Op.WORLDMATRIXNUMBER, Op.MAT_WORLD, float1(p)); break;
				case Op.BONEMATRIXDATA: state.writeFloat(Op.BONEMATRIXNUMBER, Op.MAT_BONES, float1(p)); break;
				case Op.TGENMATRIXDATA: state.writeFloat(Op.TGENMATRIXNUMBER, Op.MAT_TEXTURE, float1(p)); break;
				
				// No invalidate prim
				case Op.BASE:
				case Op.IADDR:
				case Op.VADDR:
				case Op.OFFSETADDR:
					break;

				default: if (state.data[op] != p) this.finishPrimBatch(); break;
			}
			state.data[op] = p;
		}

		this.current4 = current4;
		this.finishPrimBatch();

		this.stats.totalStalls++;
		this.stats.primCount = localPrimCount;
		this.stats.totalCommands += totalCommandsLocal;
		this.status = this.completed ? DisplayListStatus.Completed :
			this.isStalled ? DisplayListStatus.Stalling : DisplayListStatus.Drawing;
	}

	vertexInfo = new VertexInfo();

	private prim(p: number):PrimAction {
        const vertexCount = param16(p, 0);
        const primitiveType = <PrimitiveType>param3(p, 16);
        if (vertexCount <= 0) return PrimAction.NOTHING

        const memory = this.memory;
        const state = this.state;
        const stats = this.stats;
        const vertexInfo = this.vertexInfo.setState(this.state);
        const vertexSize = vertexInfo.size * vertexInfo.realMorphingVertexCount;
        const vertexAddress = state.getAddressRelativeToBaseOffset(vertexInfo.address);
        const indicesAddress = state.getAddressRelativeToBaseOffset(state.indexAddress);
        const hasIndices = (vertexInfo.index != IndexEnum.Void);

        if (hasIndices) {
			stats.indexCount++;
		} else {
			stats.nonIndexCount++;
		}

		this.primBatchPrimitiveType = primitiveType;
		
		//if (vertexState.realWeightCount > 0) debugger;
		
		switch (primitiveType) {
			case PrimitiveType.Triangles: stats.trianglePrimCount++; break;
			case PrimitiveType.TriangleStrip: stats.triangleStripPrimCountalue++; break;
			case PrimitiveType.Sprites: stats.spritePrimCount++; break;
			default: stats.otherPrimCount++; break;
		}

        const vertexInput: Uint8Array = this.memory.getPointerU8Array(vertexAddress);
        const drawType = DRAW_TYPE_CONV[primitiveType];

		switch (vertexInfo.index) {
			case IndexEnum.Void:
				this.primOptimizedNoIndex(primitiveType, (drawType == PrimDrawType.BATCH_DRAW_DEGENERATE), vertexSize, vertexInfo, vertexInput);
			break;
			case IndexEnum.Byte:
			case IndexEnum.Short:
				if (primitiveType == PrimitiveType.Sprites) {
					throw new Error('@TODO: Sprites with indices not implemented!');
				}

                let totalVertices = 0;
                if (vertexInfo.index == IndexEnum.Byte) {
					totalVertices = optimizedDrawBuffer.addVerticesIndicesList(this.memory.getPointerU8Array(indicesAddress, vertexCount));
				} else {
					totalVertices = optimizedDrawBuffer.addVerticesIndicesList(this.memory.getPointerU16Array(indicesAddress, vertexCount * 2));
				}
				optimizedDrawBuffer.addVerticesData(vertexInput, totalVertices * vertexSize);
				return PrimAction.FLUSH_PRIM;
		}

		return (drawType == PrimDrawType.SINGLE_DRAW) ? PrimAction.FLUSH_PRIM : PrimAction.NOTHING;
	}

	private primOptimizedNoIndex(primitiveType: PrimitiveType, drawTypeDegenerated: boolean, vertexSize:number, vertexInfo:VertexInfo, vertexInput: Uint8Array) {
        let current4 = (this.current4 - 1) | 0;
        let batchPrimCount = this.batchPrimCount | 0;
        const _optimizedDrawBuffer = optimizedDrawBuffer;
        let p2 = 0;
        let vertex2Count = 0;
        const memory = this.memory;
        let totalVertexCount = 0;
        const isSprite = (primitiveType == PrimitiveType.Sprites);
        primitiveType |= 0;
		vertexSize |= 0;
		while (this.stall4 === 0 || current4 !== this.stall4) {
			p2 = memory.lw_2(current4) | 0;
			if ((((p2 >> 24) & 0xFF) != Op.PRIM) || (param3(p2, 16) != primitiveType)) break;
			vertex2Count = param16(p2, 0) | 0;
			if (isSprite) {
				const pairedCount = vertex2Count & ~1;
				if (pairedCount > 0) {
					const offset = totalVertexCount * vertexSize;
					const size = pairedCount * vertexSize;
					const endpoints = vertexInput.subarray(offset, offset + size);
					_optimizedDrawBuffer.addVerticesIndicesSprite(pairedCount);
					if (vertexInfo.transform2D && vertexInfo.realMorphingVertexCount === 1) {
						_optimizedDrawBuffer.addVerticesDataSprite(endpoints, size, pairedCount, vertexInfo);
					} else {
						_optimizedDrawBuffer.addVerticesData(endpoints, size);
					}
				}
			} else {
				if (drawTypeDegenerated && (batchPrimCount > 0)) _optimizedDrawBuffer.join(vertexSize);
				_optimizedDrawBuffer.addVerticesIndices(vertex2Count);
			}
			totalVertexCount += vertex2Count;
			current4++;
			batchPrimCount++;
		}

		this.stats.vertexCount += totalVertexCount;
		let totalVerticesSize = totalVertexCount * vertexSize;
		if (!isSprite) {
			_optimizedDrawBuffer.addVerticesData(vertexInput, totalVerticesSize);
		}
		vertexInfo.address += totalVerticesSize;
		this.state.vertex.address = vertexInfo.address; 
		this.batchPrimCount = batchPrimCount;
		this.current4 = current4;
	}

	vertexInfo2: VertexInfo = new VertexInfo();
	private bezier(p: number) {
		/*
		let state = this.state;

		let ucount = param8(p, 0);
		let vcount = param8(p, 8);
		let divs = state.patch.divs;
		let divt = state.patch.divt;
		let vertexState = state.vertex;
		let vertexInfo2 = this.vertexInfo2.setState(state);
		let vertexAddress = state.getAddressRelativeToBaseOffset(state.vertex.address);
		let vertexInput8 = this.memory.getPointerU8Array(vertexAddress);

		vertexInfo2.texture = _state.NumericEnum.Float;

		let getBezierControlPoints = (ucount: number, vcount: number) => {
			let controlPoints = ArrayUtils.create2D<_state.Vertex>(ucount, vcount);

			let mipmap = state.texture.mipmaps[0];
			let scale = mipmap.textureWidth / mipmap.bufferWidth;
			for (let u = 0; u < ucount; u++) {
				for (let v = 0; v < vcount; v++) {
					let vertex = vertexReader.readOne(vertexInput8, null, v * ucount + u);;
					controlPoints[u][v] = vertex;
					vertex.tx = (u / (ucount - 1)) * scale;
					vertex.ty = (v / (vcount - 1));
					//Console.WriteLine("getControlPoints({0}, {1}) : {2}", u, v, controlPoints[u, v]);
				}
			}
			return controlPoints;
		};

		let controlPoints = getBezierControlPoints(ucount, vcount);
		let vertices2: _state.Vertex[] = [];
		vertices2.push(controlPoints[0][0]);
		vertices2.push(controlPoints[ucount - 1][0]);
		vertices2.push(controlPoints[0][vcount - 1]);

		vertices2.push(controlPoints[ucount - 1][0]);
		vertices2.push(controlPoints[ucount - 1][vcount - 1]);
		vertices2.push(controlPoints[0][vcount - 1]);

		this.drawDriver.queueBatch(new _vertex.UnoptimizedBatch(state, _state.PrimitiveType.Triangles, vertices2, vertexInfo2));
		*/
	}

	runUntilStall() {
		if (this.status === DisplayListStatus.Paused) return;
		this.started = true;
		if (this.context && !this.contextSaved) {
			this.state.saveContext(this.context);
			this.contextSaved = true;
		}
		if (!this.hasMoreInstructions) {
			if (this.isStalled && !this.completed) this.status = DisplayListStatus.Stalling;
			return;
		}
		this.status = DisplayListStatus.Drawing;
		while (this.hasMoreInstructions) {
			//try {
			this.runUntilStallInner();
			/*
		} catch (e) {
			console.log(e);
			console.log(e['stack']);
		}
		*/
		}
    }

    updateStall(stall: number) {
        this.stall4 = ((stall >>> 2) & Memory.MASK);
        this.runner.schedule();
    }

	start(context: Stream | null, paused: boolean) {
		this.context = context;
		this.contextSaved = false;
		this.callstackIndex = 0;
		this.started = false;
		this.status = paused ? DisplayListStatus.Paused : DisplayListStatus.Queued;
        this.valid = true;
        this.completed = false;

        this.runner.schedule();
    }

    waitAsync() {
        if (this.completed) return 0;
        if (!this.promise) this.promise = new PromiseFast(resolve => this.promiseResolve = resolve);
        return this.promise;
    }
}

class PspGpuListRunner {
    private lists: PspGpuList[] = [];
	private runningLists: PspGpuList[] = [];
	private nextListIndex = 0;
	private drawWait: {promise: PromiseFast<number>, resolve: (status: number) => void, reject: (error: Error) => void} | null = null;
	private scheduled = false;
	private processing = false;
	readonly state = new GpuState();

	constructor(private memory: Memory, private stats: GpuStats, private gpu: PspGpu, private callbackManager: CpuExecutor) {
        for (let n = 0; n < displayListCount; n++) {
            this.lists.push(new PspGpuList(displayListIdBase + n, stats, memory, this, gpu, callbackManager, this.state));
        }
    }
	
    allocate(head: boolean) {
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

	hasDuplicate(start4: number, stackAddress: number) {
		return this.runningLists.some(list => list.start4 === start4 ||
			(stackAddress !== 0 && list.started && list.stackAddress === stackAddress));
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
				list.runUntilStall();
				if (!list.completed) break;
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
        this.drawWait = null;
        try {
            const result = this.gpu.finishDrawSync();
            if (typeof result === 'number') wait.resolve(result);
            else result.thenFast(wait.resolve, wait.reject);
        } catch (error) {
            wait.reject(error as Error);
        }
	}

	reset() {
		for (const list of this.lists) list.invalidate();
		// GE waiters survive a break and are released when the queue or slot completes again.
		this.runningLists.length = 0;
		this.nextListIndex = 0;
	}

	peek() {
		return this.current?.status ?? DisplayListStatus.Completed;
	}

	waitAsync() {
		if (!this.current) return this.gpu.finishDrawSync();
		if (!this.drawWait) {
			let resolve!: (status: number) => void;
			let reject!: (error: Error) => void;
			const promise = new PromiseFast<number>((onResolve, onReject) => {
				resolve = onResolve;
				reject = onReject;
			});
			this.drawWait = {promise, resolve, reject};
		}
		return this.drawWait.promise;
    }
}

export class PspGpuCallback {
	constructor(public cpuState: CpuState, public signalFunction: number, public signalArgument: number, public finishFunction: number, public finishArgument: number) {
	}
}

export class PspGpu implements Component {
    //private gl: WebGLRenderingContext;
	private listRunner: PspGpuListRunner;
	callbacks = new UidCollection<PspGpuCallback>(1);
	private vblankSubscription?: Cancelable;

	constructor(private memory: Memory, private display: IPspDisplay, private cpuExecutor: CpuExecutor, public stats: GpuStats) {
		/*
		try {
			this.driver = new WebGlPspDrawDriver(memory, display, canvas);
		} catch (e) {
			this.driver = new _driver.BaseDrawDriver();
		}
		globalDriver = this.driver;
		*/
		//this.driver = new Context2dPspDrawDriver(memory, canvas);

		this.listRunner = new PspGpuListRunner(memory, this.stats, this, this.cpuExecutor);
    }
	
	dumpCommands() {
		dumpFrameCommands = true;
	}

	get state() { return this.listRunner.state; }

	dequeueList(id: number) { return this.listRunner.dequeue(id); }

	breakLists(mode: number) {
		this.listRunner.runPending();
		const list = this.listRunner.current;
		if (!list) return SceKernelErrors.ERROR_ALREADY;
		if (mode === 1) {
			this.listRunner.reset();
			return 0;
		}
		if (list.status === DisplayListStatus.Paused) return SceKernelErrors.ERROR_BUSY;
		list.start4 = list.current4;
		list.status = DisplayListStatus.Paused;
		return list.id;
	}

	continueList(compiledSdkVersion: number) {
		const list = this.listRunner.current;
		if (!list) return 0;
		if (list.status !== DisplayListStatus.Paused) {
			return compiledSdkVersion >= 0x02000000 ? SceKernelErrors.ERROR_ALREADY : -1;
		}
		list.status = DisplayListStatus.Queued;
		this.listRunner.schedule();
		return 0;
	}

	saveContext(context: Stream | null) {
		this.listRunner.runPending();
		if (this.listRunner.current && this.listRunner.peek() !== DisplayListStatus.Paused) return -1;
		if (!context || context.available < GpuState.contextSize) return SceKernelErrors.ERROR_INVALID_POINTER;
		this.state.saveContext(context);
		return 0;
	}

	restoreContext(context: Stream | null) {
		this.listRunner.runPending();
		if (this.listRunner.current && this.listRunner.peek() !== DisplayListStatus.Paused) return SceKernelErrors.ERROR_BUSY;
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
		this.clearBatches();
		this.onDrawBatches.clear();
    }

	listEnqueue(start: number, stall: number, callbackId: number, argsPtr: Stream | null, head = false, compiledSdkVersion = 0) {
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
        if (head || compiledSdkVersion >= 0x02000000) runner.runPending();
        if (head && runner.current && runner.current.status !== DisplayListStatus.Paused) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        const start4 = (start >>> 2) & Memory.MASK;
        if (compiledSdkVersion >= 0x02000000 && runner.hasDuplicate(start4, stackAddress)) {
            return SceKernelErrors.ERROR_BUSY;
        }
        const context = this.memory.getPointerStream(contextAddress);
        const list = runner.allocate(head);
        if (!list) return SceKernelErrors.ERROR_OUT_OF_MEMORY;
        list.start4 = list.current4 = start4;
        list.stall4 = ((stall >>> 2) & Memory.MASK);
        list.stackAddress = stackAddress;
		list.callbackId = callbackId;
        list.start(context && context.available >= GpuState.contextSize ? context : null, head);
        return list.id;
    }

    listSync(displayListId: number, syncType: SyncType) {
        //console.log('listSync');
		//overlay.update();
        const list = this.listRunner.getById(displayListId);
        if (!list) return SceKernelErrors.ERROR_INVALID_ID;
        if (syncType !== SyncType.Peek && syncType !== SyncType.WaitForCompletion) return SceKernelErrors.ERROR_INVALID_MODE;
        if (syncType === SyncType.Peek) this.listRunner.runPending();
        return syncType === SyncType.Peek ? list.status : list.waitAsync();
		//return 0;
    }

    updateStallAddr(displayListId: number, stall: number) {
        this.listRunner.runPending();
        const list = this.listRunner.getById(displayListId);
        if (!list) return SceKernelErrors.ERROR_INVALID_ID;
        if (list.completed) return SceKernelErrors.ERROR_ALREADY;
        list.updateStall(stall);
        return 0;
    }
	
	end() {
	}

	textureFlush(state:GpuState) {
	}
	
	textureSync(state:GpuState) {
	}
	
	private batches: OptimizedBatch[] = [];
	queueBatch(batch:OptimizedBatch) {
		this.batches.push(batch);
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
	
	private wv = new WatchValue(false);
	sync() {
		this.wv.value = true;
	}
	
	public freezing = new WatchValue(false);

	private lastTime = 0;
	private clearBatches() {
		optimizedDrawBuffer.reset();
		this.batches = [];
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
			this.onDrawBatches.dispatch(optimizedDrawBuffer, this.batches);
		} finally {
			this.clearBatches();
		}
		return true;
	}

	finishDrawSync(): number | PromiseFast<number> {
		try {
			if (this.presentBatches() && !this.wv.value) {
				return this.wv.waitUntilValueAsync(true).thenFast(() =>
					this.freezing.waitUntilValueAsync(false).thenFast(() => 0));
			}
			return this.freezing.value ? this.freezing.waitUntilValueAsync(false).thenFast(() => 0) : 0;
		} catch (error) {
			const failure = error as Error;
			EmulatorUI.openMessageAsync(failure.stack || failure.message);
			throw error;
		}
	}

	drawSync(syncType: SyncType): number | PromiseFast<number> {
		if (syncType !== SyncType.Peek && syncType !== SyncType.WaitForCompletion) return SceKernelErrors.ERROR_INVALID_MODE;
		if (syncType === SyncType.Peek) {
			this.listRunner.runPending();
			return this.listRunner.peek();
		}
		return this.listRunner.waitAsync();
	}
}

const enum PrimAction {
	NOTHING = 0,
	FLUSH_PRIM = 1,
}

//overlay.update();
