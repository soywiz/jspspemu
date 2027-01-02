import {GPUTextureUsage, GPUBufferUsage, GPUMapMode, GPUShaderStage} from './flags';
import {GpuStats} from '../gpu_stats';
import {GpuState, PrimitiveType, CullingDirection, TestFunctionEnum, GuBlendingEquation, GuBlendingFactor, StencilOperationEnum, StencilState} from '../gpu_state';
import {GpuOpCodes as Op} from '../gpu_opcodes';
import {geReciprocalTable, geReciprocalSqrtTable} from '../gpu_math';
import {PixelConverter, PixelFormat} from '../../pixelformat';
import {depthFormat, Framebuffer, ResidentFramebufferTexture} from './framebuffer';
import {DrawParameters} from './parameters';
import {Effect, geShader, primitiveIndexFeature} from './shaders';
import type {TextureScaler} from './texture_scaler';
import {isWebKit} from '../../../global/browser';

export const enum Clear { Color = 1, Stencil = 2, Depth = 4 }
export const defaultFastBlend16Bit = true;
const mappedUploadThreshold = 256 * 1024;
const maxReusableUploadSize = 4 * 1024 * 1024;
const maxRetainedUploadBytes = 32 * 1024 * 1024;
const maxRetainedUploads = 12;
const maxOcclusionPipelines = 8;
const maxSpecializedPipelines = 8;
const specializedPipelineWarmupDraws = 40;
const additionalEffectWarmupFrames = 30;
const projectedAtlasWarmupFrames = 60;
const baseFamilyWarmupFrames = 8;

interface MappedUploadBuffers {
    owned: Set<GPUBuffer>;
    ready: GPUBuffer[];
    bytes: number;
}

export function expandStencilBits(value: number, bits: number) {
    if (bits === 1) return value & 0x80 ? 255 : 0;
    if (bits === 4) return (value & 0xf0) | (value >>> 4);
    return value;
}

const compare: GPUCompareFunction[] = ['never','always','equal','not-equal','less','less-equal','greater','greater-equal'];
const operations: GPUStencilOperation[] = ['keep','zero','replace','invert','increment-clamp','decrement-clamp'];

// A 5551 stencil is stored as either 0 or 255. Reserve WebGPU's shared
// compare/replace reference for 255, so even a conditional INCR sets the
// entire bit. REPLACE uses the high bit of the original PSP reference.
const replaceZero: GPUStencilOperation[] = ['keep','zero','zero','invert','replace','zero'];
const replaceOne: GPUStencilOperation[] = ['keep','zero','replace','invert','replace','zero'];

function stencil5551(stencil: StencilState): GPUStencilFaceState {
    const ref = stencil.funcRef & stencil.funcMask;
    const passes = (value: number) => {
        switch (stencil.func & 7) {
            case TestFunctionEnum.Always: return true;
            case TestFunctionEnum.Equal: return ref === value;
            case TestFunctionEnum.NotEqual: return ref !== value;
            case TestFunctionEnum.Less: return ref < value;
            case TestFunctionEnum.LessOrEqual: return ref <= value;
            case TestFunctionEnum.Greater: return ref > value;
            case TestFunctionEnum.GreaterOrEqual: return ref >= value;
            default: return false;
        }
    };
    const zero = passes(0), one = passes(stencil.funcMask);
    const ops = stencil.funcRef & 0x80 ? replaceOne : replaceZero;
    return {
        compare: zero ? (one ? 'always' : 'not-equal') : (one ? 'equal' : 'never'),
        failOp: ops[stencil.fail], depthFailOp: ops[stencil.zfail], passOp: ops[stencil.zpass],
    };
}

// The GE color factors refer to the opposite input.
const sourceFactors: GPUBlendFactor[] = ['dst','one-minus-dst','src-alpha','one-minus-src-alpha'];
const destinationFactors: GPUBlendFactor[] = ['src','one-minus-src','src-alpha','one-minus-src-alpha'];
const blendOps: GPUBlendOperation[] = ['add','subtract','reverse-subtract','min','max'];

function nativeBlendFactor(mode: GuBlendingFactor, factors: GPUBlendFactor[], fixed: number, precise: boolean): GPUBlendFactor | undefined {
    if (mode < GuBlendingFactor.GU_DST_ALPHA) return factors[mode];
    if (precise || mode < GuBlendingFactor.GU_FIX) return undefined;
    const color = fixed & 0xffffff;
    return color === 0 ? 'zero' : color === 0xffffff ? 'one' : 'constant';
}

// PMSKC protects individual bits. WebGPU can skip an entire channel, but a
// partially protected byte still needs the old destination in the shader.
export function rgbWriteMask(mask: number) {
    if (!mask) return 7;
    const r = mask & 255, g = (mask >>> 8) & 255, b = mask >>> 16;
    if ((r && r !== 255) || (g && g !== 255) || (b && b !== 255)) return undefined;
    return (r ? 0 : 1) | (g ? 0 : 2) | (b ? 0 : 4);
}

export function nativeColorBlend(state: GpuState, precise: boolean, fastBlend16Bit: boolean = defaultFastBlend16Bit):
    {component: GPUBlendComponent; constant?: number; alphaAdd?: boolean; doubleAlphaAdd?: boolean;
        scaleDestination?: boolean; fixedSource?: number; clearStencilOnDepthFail?: boolean; stencilBlend?: boolean} | undefined {
    const {blending, data} = state;
    const {equation, functionSource, functionDestination} = blending;
    // Fast mode dithers the source before blending. On RGB565 restrict this
    // approximation to source-over and selected effects with a unit destination.
    const unitSource = functionSource === GuBlendingFactor.GU_FIX && (data[Op.SFIX] & 0xffffff) === 0xffffff;
    const sourceOver = functionDestination === GuBlendingFactor.GU_ONE_MINUS_SRC_ALPHA &&
        (functionSource === GuBlendingFactor.GU_SRC_ALPHA || unitSource);
    const unitDestination = functionDestination === GuBlendingFactor.GU_FIX && (data[Op.DFIX] & 0xffffff) === 0xffffff;
    const fixedAdd = functionSource === GuBlendingFactor.GU_FIX && unitDestination;
    const alphaEffect = functionSource === GuBlendingFactor.GU_SRC_ALPHA && unitDestination &&
        (equation === GuBlendingEquation.Add || equation === GuBlendingEquation.ReverseSubstract);
    const rgba4444 = state.drawPixelFormat === PixelFormat.RGBA_4444;
    const allowFast4444 = rgba4444 && fastBlend16Bit && !precise;
    // Both operands stay on the four-bit grid. For addition, quantizing the
    // weighted source before summing can differ from GE rounding by one step.
    const fast4444 = allowFast4444 &&
        (equation === GuBlendingEquation.Max || (alphaEffect && equation === GuBlendingEquation.Add));
    // The host blend unit can combine these fragments without a destination
    // copy. Keep the result at host precision until the next framebuffer pack.
    // Both factors use source alpha, so the hardware stencil test and writes stay independent.
    const fastSourceOver4444 = allowFast4444 && equation === GuBlendingEquation.Add && sourceOver &&
        functionSource === GuBlendingFactor.GU_SRC_ALPHA && !state.dithering.enabled && !state.logicOp.enabled;
    // On 8888, fast alpha blending applies the dither to the source before
    // hardware blending. Precise mode adds it after blending, even on 8888.
    const colorProduct = functionSource === GuBlendingFactor.GU_SRC_COLOR &&
        functionDestination === GuBlendingFactor.GU_SRC_COLOR && !state.stencil.enabled;
    const fastDither8888 = !precise && state.drawPixelFormat === PixelFormat.RGBA_8888 &&
        equation === GuBlendingEquation.Add && ((functionSource === GuBlendingFactor.GU_SRC_ALPHA && sourceOver) ||
            (unitSource && functionDestination === GuBlendingFactor.GU_SRC_ALPHA) || colorProduct);
    const fastDither = fastBlend16Bit && !precise && (state.drawPixelFormat === PixelFormat.RGBA_5551 || fast4444 ||
        (state.drawPixelFormat === PixelFormat.RGBA_5650 &&
            (alphaEffect || (equation === GuBlendingEquation.Add && (sourceOver || fixedAdd)))));
    const mask = data[Op.PMSKC] & 0xffffff;
    if (state.clearing || !blending.enabled || equation === GuBlendingEquation.Abs ||
        (state.dithering.enabled && !fastDither && !fastDither8888) ||
        (rgba4444 && !fast4444 && !fastSourceOver4444) ||
        (state.drawPixelFormat === PixelFormat.RGBA_5650 && (precise || !fastBlend16Bit)) ||
        (mask && (precise || state.drawPixelFormat !== PixelFormat.RGBA_8888 || rgbWriteMask(mask) === undefined)) ||
        (state.logicOp.enabled && (data[Op.LOP] & 15) !== 3)) return undefined;
    if (fast4444) {
        if (equation === GuBlendingEquation.Max) return {component: {operation: 'max', srcFactor: 'one', dstFactor: 'one'}};
        return {component: {operation: 'add', srcFactor: 'one', dstFactor: 'one'}, alphaAdd: true};
    }
    // With FIX black the source term vanishes. Both remaining terms can
    // multiply the live destination, even when the GE factor exceeds one.
    if (!precise && state.drawPixelFormat === PixelFormat.RGBA_8888 &&
        (equation === GuBlendingEquation.Add || equation === GuBlendingEquation.ReverseSubstract) &&
        functionSource === GuBlendingFactor.GU_FIX && !(data[Op.SFIX] & 0xffffff) &&
        functionDestination === GuBlendingFactor.GU_DOUBLE_SRC_ALPHA) {
        return {component: {operation: 'add', srcFactor: 'dst', dstFactor: 'src-alpha'}, scaleDestination: true};
    }
    // Compute the source term before normalized attachment alpha clamps. The
    // destination can use zero, a unit factor, or the saturated inverse of 2a.
    const additiveSource = state.drawPixelFormat === PixelFormat.RGBA_8888 ||
        (fastBlend16Bit && state.drawPixelFormat === PixelFormat.RGBA_5551);
    const inverseDouble = functionDestination === GuBlendingFactor.GU_ONE_MINUS_DOUBLE_SRC_ALPHA;
    const zeroDestination = state.drawPixelFormat === PixelFormat.RGBA_8888 &&
        functionDestination === GuBlendingFactor.GU_FIX && !(data[Op.DFIX] & 0xffffff);
    if (!precise && additiveSource && equation === GuBlendingEquation.Add &&
        functionSource === GuBlendingFactor.GU_DOUBLE_SRC_ALPHA && (unitDestination || zeroDestination || inverseDouble)) {
        const dstFactor = inverseDouble ? 'one-minus-src-alpha' : zeroDestination ? 'zero' : 'one';
        return {component: {operation: 'add', srcFactor: 'one', dstFactor},
            doubleAlphaAdd: true};
    }
    // Seed attachment alpha once from PSP stencil. When stencil is disabled,
    // overlapping fragments must keep that alpha while blending into live RGB.
    const stencil = state.stencil;
    if (!precise && !mask && !stencil.enabled && state.drawPixelFormat === PixelFormat.RGBA_8888 &&
        equation === GuBlendingEquation.Add && functionSource === GuBlendingFactor.GU_DST_ALPHA &&
        functionDestination === GuBlendingFactor.GU_FIX && (unitDestination || !(data[Op.DFIX] & 0xffffff))) {
        // The shader scales the source with the original GE integer formula.
        // With a zero or unit destination, WebGPU can complete the sum exactly.
        return {component: {operation: 'add', srcFactor: 'one', dstFactor: unitDestination ? 'one' : 'zero'}, stencilBlend: true};
    }
    if (!precise && !stencil.enabled && state.drawPixelFormat === PixelFormat.RGBA_8888 &&
        equation === GuBlendingEquation.Add && functionSource === GuBlendingFactor.GU_DST_ALPHA &&
        functionDestination === GuBlendingFactor.GU_ONE_MINUS_DST_ALPHA) {
        return {component: {operation: 'add', srcFactor: 'dst-alpha', dstFactor: 'one-minus-dst-alpha'}};
    }
    // Both depth outcomes can consume the mask. Only the RGB term depends
    // on Z, so compare against a snapshot when depth writes are disabled.
    const inverse = functionSource === GuBlendingFactor.GU_ONE_MINUS_DST_ALPHA;
    if (!precise && !mask && state.drawPixelFormat === PixelFormat.RGBA_8888 && equation === GuBlendingEquation.Add &&
        unitDestination && stencil.enabled && !(data[Op.PMSKA] & 255)) {
        if ((inverse || functionSource === GuBlendingFactor.GU_DST_ALPHA) && stencil.func === TestFunctionEnum.Always &&
            stencil.zfail === StencilOperationEnum.Zero && stencil.zpass === StencilOperationEnum.Zero &&
            state.depthTest.enabled && state.depthTest.mask && state.depthTest.func === TestFunctionEnum.GreaterOrEqual) {
            return {component: {operation: 'add', srcFactor: inverse ? 'one-minus-dst-alpha' : 'dst-alpha', dstFactor: 'one'},
                clearStencilOnDepthFail: true};
        }
        // With replacement on pass, a failed fragment must leave both values alone.
        if (functionSource === GuBlendingFactor.GU_DST_ALPHA && stencil.fail === StencilOperationEnum.Keep &&
            stencil.zfail === StencilOperationEnum.Keep && stencil.zpass === StencilOperationEnum.Replace) {
            return {component: {operation: 'add', srcFactor: 'dst-alpha', dstFactor: 'one'}};
        }
    }
    const srcFactor = nativeBlendFactor(functionSource, sourceFactors, data[Op.SFIX], precise);
    const dstFactor = nativeBlendFactor(functionDestination, destinationFactors, data[Op.DFIX], precise);
    if (!srcFactor || !dstFactor) return undefined;
    const operation = blendOps[equation] ?? 'add';
    if (operation === 'min' || operation === 'max') return {component: {operation, srcFactor: 'one', dstFactor: 'one'}};
    if (srcFactor === 'constant' && dstFactor === 'constant') {
        // WebGPU has one blend constant, which either input can also use inverted.
        const source = data[Op.SFIX] & 0xffffff;
        const destination = data[Op.DFIX] & 0xffffff;
        if (source !== destination && (source ^ destination) !== 0xffffff) {
            // Apply SFIX with GE integer rounding after fog, leaving the
            // hardware blend constant available for the destination. Fast
            // RGBA5551 dithers this source term before hardware blending.
            if (!additiveSource || equation !== GuBlendingEquation.Add) return undefined;
            return {component: {operation, srcFactor: 'one', dstFactor}, constant: destination, fixedSource: source};
        }
        return {component: {operation, srcFactor, dstFactor: source === destination ? 'constant' : 'one-minus-constant'},
            constant: source};
    }
    const constant = srcFactor === 'constant' ? data[Op.SFIX] : dstFactor === 'constant' ? data[Op.DFIX] : undefined;
    return {component: {operation, srcFactor, dstFactor}, constant};
}

export interface PipelineState {
    topology: GPUPrimitiveTopology;
    expandLines?: boolean;
    shader?: keyof typeof shaderVariants;
    cullMode: GPUCullMode;
    blend?: GPUBlendComponent;
    writeMask: number;
    depthWriteEnabled: boolean;
    depthCompare: GPUCompareFunction;
    stencil?: GPUStencilFaceState;
    stencilReadMask: number;
    stencilWriteMask: number;
}

// Fix only the effects guaranteed by each family. Other allowed flags
// stay dynamic so lighting, fog and filtering can share a pipeline.
const meshRequired = Effect.Triangle | Effect.Textured;
const spriteRequired = Effect.Through | Effect.Sprite | Effect.Textured | Effect.SpritePlane;
const commonEffects = Effect.Depth | Effect.ClampDepth | Effect.Magnify | Effect.StencilBlend;
const meshEffects = meshRequired | commonEffects | Effect.Lighting | Effect.Fog | Effect.CullStrip | Effect.Projection |
    Effect.Dither;
const spriteEffects = spriteRequired | commonEffects | Effect.ScaledSprite;
const litDepthMesh = Effect.Triangle | Effect.Lighting | Effect.Fog | Effect.Depth;
const litTexturedMesh = litDepthMesh | Effect.Textured;
const litTexturedStrip = litTexturedMesh | Effect.CullStrip | Effect.ClampDepth;
const foggedTexturedStrip = Effect.Triangle | Effect.Textured | Effect.Fog | Effect.Depth | Effect.ClampDepth | Effect.CullStrip;
const litDitheredMesh = litTexturedMesh | Effect.Dither;
const litDitheredStrip = litTexturedStrip | Effect.Dither;
const litDitheredMagnifiedMesh = litDitheredMesh | Effect.Magnify;
const litUntexturedMesh = litDepthMesh | Effect.ClampDepth;
const litUntexturedStrip = litUntexturedMesh | Effect.CullStrip;
const litMagnifiedMesh = litTexturedMesh | Effect.Magnify;
const litMagnifiedClampedMesh = litMagnifiedMesh | Effect.ClampDepth;
const litMagnifiedStrip = litTexturedStrip | Effect.Magnify;
const solidThroughSpriteEffects = Effect.Through | Effect.Sprite | Effect.ClampDepth;
const linearThroughSpriteEffects = spriteRequired | Effect.ClampDepth;
const foggedProjectedAtlasSprite = Effect.Projected | Effect.Sprite | Effect.Fog | Effect.Textured |
    Effect.Depth | Effect.ClampDepth | Effect.AtlasQuads;
const shaderVariants = {
    mesh: {id: 1, constants: {effectMask: meshEffects >>> 0, requiredEffects: meshRequired}},
    sprite: {id: 2, constants: {effectMask: spriteEffects >>> 0, requiredEffects: spriteRequired}},
    texturePlanes: {id: 3, constants: {bufferedTexturePlanes: 1}},
    litDitheredStrip: {id: 4, constants: {effectMask: 0, requiredEffects: litDitheredStrip}},
    litDitheredMagnifiedMesh: {id: 5, constants: {effectMask: 0, requiredEffects: litDitheredMagnifiedMesh}},
    litUntexturedMesh: {id: 6, constants: {effectMask: 0, requiredEffects: litUntexturedMesh}},
    litUntexturedStrip: {id: 7, constants: {effectMask: 0, requiredEffects: litUntexturedStrip}},
    litDitheredMesh: {id: 8, constants: {effectMask: 0, requiredEffects: litDitheredMesh}},
    litTexturedMesh: {id: 9, constants: {effectMask: 0, requiredEffects: litTexturedMesh}},
    litTexturedStrip: {id: 10, constants: {effectMask: 0, requiredEffects: litTexturedStrip}},
    litMagnifiedMesh: {id: 11, constants: {effectMask: 0, requiredEffects: litMagnifiedMesh}},
    litMagnifiedClampedMesh: {id: 12, constants: {effectMask: 0, requiredEffects: litMagnifiedClampedMesh}},
    litMagnifiedStrip: {id: 13, constants: {effectMask: 0, requiredEffects: litMagnifiedStrip}},
    throughSolidSprite: {id: 14, constants: {effectMask: 0, requiredEffects: solidThroughSpriteEffects}},
    throughLinearSprite: {id: 15, constants: {effectMask: 0, requiredEffects: linearThroughSpriteEffects, linearMeshSampling: 1}},
    foggedTexturedStrip: {id: 16, constants: {effectMask: Effect.StripBias, requiredEffects: foggedTexturedStrip}},
    foggedProjectedAtlasSprite: {id: 17, constants: {effectMask: 0, requiredEffects: foggedProjectedAtlasSprite}},
};

type SpecializedEffectShader = Exclude<keyof typeof shaderVariants, 'mesh' | 'sprite' | 'texturePlanes'>;
const litMeshShaders: Readonly<Partial<Record<number, SpecializedEffectShader>>> = {
    [litTexturedMesh]: 'litTexturedMesh',
    [litTexturedStrip]: 'litTexturedStrip',
    [litDitheredMesh]: 'litDitheredMesh',
    [litDitheredStrip]: 'litDitheredStrip',
};
// Let the first shader families warm up before adding more effects.
const effectShadersAfterWarmup: Readonly<Partial<Record<number, SpecializedEffectShader>>> = {
    [litMagnifiedMesh]: 'litMagnifiedMesh',
    [litMagnifiedClampedMesh]: 'litMagnifiedClampedMesh',
    [litMagnifiedStrip]: 'litMagnifiedStrip',
    [litUntexturedStrip]: 'litUntexturedStrip',
    [solidThroughSpriteEffects]: 'throughSolidSprite',
    [foggedProjectedAtlasSprite]: 'foggedProjectedAtlasSprite',
    // Per-strip mip bias remains a uniform flag on the same pipeline.
    [foggedTexturedStrip]: 'foggedTexturedStrip',
    [foggedTexturedStrip | Effect.StripBias]: 'foggedTexturedStrip',
};
interface SpecializedPipeline {
    draws: number;
    requested?: boolean;
    pipeline?: GPURenderPipeline;
}

function readsDestinationAlpha(blend?: GPUBlendComponent) {
    return blend?.srcFactor === 'dst-alpha' || blend?.srcFactor === 'one-minus-dst-alpha';
}

export function pipelineState(state: GpuState, primitive: PrimitiveType, blend?: GPUBlendComponent, effects = 0): PipelineState {
    const {clearing, clearFlags, culling, depthTest, stencil} = state;
    const cull = !clearing && culling.enabled && primitive !== PrimitiveType.Sprites;
    const bits = PixelConverter.framebufferStencilBits(state.drawPixelFormat);
    const clearStencil = !!(clearing && (clearFlags & Clear.Stencil) && bits);
    const clearDepth = !!(clearing && (clearFlags & Clear.Depth));
    const depth = !clearing && depthTest.enabled;
    const useStencil = !clearing && stencil.enabled;
    const stencilFace: GPUStencilFaceState | undefined = clearStencil ? {passOp: 'replace'} :
        !useStencil ? undefined : bits === 1 ? stencil5551(stencil) : {
            compare: compare[stencil.func & 7], failOp: operations[stencil.fail],
            depthFailOp: operations[stencil.zfail], passOp: operations[stencil.zpass],
        };
    const stencilCompare = stencilFace?.compare ?? 'always';
    const compareReadsStencil = stencilCompare !== 'always' && stencilCompare !== 'never';
    // Both constant comparisons ignore the reference and the read mask.
    // Fold unreachable writes before deciding whether the pipeline needs stencil.
    const writesStencil = !!stencilFace && ((stencilCompare !== 'always' && (stencilFace.failOp ?? 'keep') !== 'keep') ||
        (stencilCompare !== 'never' && ((stencilFace.depthFailOp ?? 'keep') !== 'keep' || (stencilFace.passOp ?? 'keep') !== 'keep')));
    const stencilWriteMask = bits && writesStencil ? ~expandStencilBits(state.data[Op.PMSKA] & 255, bits) & 255 : 0;
    return {
        topology: primitive === PrimitiveType.Points ? 'point-list' : primitive <= PrimitiveType.LineStrip ? 'line-list' : 'triangle-list',
        shader: effects === litDitheredStrip ? 'litDitheredStrip' :
            effects === litDitheredMagnifiedMesh ? 'litDitheredMagnifiedMesh' :
            effects === litUntexturedMesh ? 'litUntexturedMesh' :
            effects === litUntexturedStrip ? 'litUntexturedStrip' :
            (effects & meshRequired) === meshRequired && !(effects & ~meshEffects) ? 'mesh' :
            (effects & spriteRequired) === spriteRequired && !(effects & ~spriteEffects) ? 'sprite' : undefined,
        cullMode: cull ? (culling.direction === CullingDirection.ClockWise ? 'front' : 'back') : 'none',
        blend, writeMask: clearing ? (clearFlags & Clear.Color ? 7 : 0) :
            useStencil && readsDestinationAlpha(blend) ? 15 : rgbWriteMask(state.data[Op.PMSKC] & 0xffffff) ?? 7,
        depthWriteEnabled: clearDepth || (depth && depthTest.mask === 0),
        depthCompare: depth ? compare[depthTest.func & 7] : 'always',
        stencil: stencilWriteMask ? stencilFace : stencilCompare === 'always' ? undefined : {compare: stencilCompare},
        stencilReadMask: useStencil && compareReadsStencil && bits !== 1 ? stencil.funcMask : 255,
        stencilWriteMask,
    };
}

export function stencilReference(state: GpuState) {
    const {stencil} = state;
    if (state.drawPixelFormat === PixelFormat.RGBA_5551 && stencil.enabled) return 255;
    return stencil.func === TestFunctionEnum.Always ?
        expandStencilBits(stencil.funcRef, PixelConverter.framebufferStencilBits(state.drawPixelFormat)) : stencil.funcRef;
}

export interface Rect { x: number; y: number; width: number; height: number }

const compareKey = {
    never: 0, always: 1, equal: 2, 'not-equal': 3, less: 4, 'less-equal': 5, greater: 6, 'greater-equal': 7,
} satisfies Record<GPUCompareFunction, number>;
const stencilOperationKey = {
    keep: 0, zero: 1, replace: 2, invert: 3, 'increment-clamp': 4, 'decrement-clamp': 5, 'increment-wrap': 6, 'decrement-wrap': 7,
} satisfies Record<GPUStencilOperation, number>;
const topologyKey = {
    'triangle-list': 0, 'point-list': 1, 'line-list': 2, 'line-strip': 3, 'triangle-strip': 4,
} satisfies Record<GPUPrimitiveTopology, number>;
const blendFactorKey = {
    zero: 0, one: 1, src: 2, 'one-minus-src': 3, 'src-alpha': 4, 'one-minus-src-alpha': 5,
    dst: 6, 'one-minus-dst': 7, 'dst-alpha': 8, 'one-minus-dst-alpha': 9, 'src-alpha-saturated': 10, constant: 11,
    'one-minus-constant': 12,
} satisfies Record<GPUBlendFactor, number>;

function pipelineColorBlend(blend: GPUBlendComponent | undefined) {
    // Adding the source with a zero destination weight writes the same RGBA
    // as disabling blending. The alpha component already uses those defaults.
    if (blend && ((blend.operation ?? 'add') !== 'add' || (blend.srcFactor ?? 'one') !== 'one' ||
        (blend.dstFactor ?? 'zero') !== 'zero')) return blend;
}

function pipelineKey(state: PipelineState) {
    const {cullMode, stencil} = state;
    const blend = pipelineColorBlend(state.blend);
    const shader = state.shader ? shaderVariants[state.shader].id : 0;
    if ((blend && blend.operation !== 'add') || state.expandLines || shader >= 16 ||
        (state.writeMask >>> 4) || ((state.stencilReadMask | state.stencilWriteMask) >>> 8)) {
        return JSON.stringify(blend === state.blend ? state : {...state, blend});
    }
    // Fit 17 raster bits, 8 blend bits and 28 stencil bits in one exact integer.
    // Blend constants are dynamic, as is the stencil reference.
    const cull = cullMode === 'front' ? 1 : cullMode === 'back' ? 2 : 0;
    const raster = state.writeMask | (Number(state.depthWriteEnabled) << 4) | (cull << 5) |
        (compareKey[state.depthCompare] << 7) | (shader << 10) | (topologyKey[state.topology] << 14);
    const factors = blend ? 1 + (blendFactorKey[blend.srcFactor ?? 'one'] << 4) + blendFactorKey[blend.dstFactor ?? 'zero'] : 0;
    const face = stencil ?
        compareKey[stencil.compare ?? 'always'] | (stencilOperationKey[stencil.failOp ?? 'keep'] << 3) |
        (stencilOperationKey[stencil.depthFailOp ?? 'keep'] << 6) | (stencilOperationKey[stencil.passOp ?? 'keep'] << 9) :
        compareKey.always;
    const stencilKey = (state.stencilReadMask << 20) | (state.stencilWriteMask << 12) | face;
    return stencilKey * 2 ** 25 + (factors << 17) + raster;
}

export class Commands {
    readonly params = new DrawParameters();
    readonly canBufferTexturePlanes: boolean;
    private readonly webKit = isWebKit();
    private readonly deferBaseFamilies = !this.webKit && /\b(?:Chrome|HeadlessChrome|Chromium)\//.test(globalThis.navigator?.userAgent ?? '');
    // WebKit can serialize GPU work behind compilation of each effect variant.
    readonly dynamicEffects = this.webKit;
    private readonly module: GPUShaderModule;
    private readonly layout: GPUPipelineLayout;
    private readonly inputs: GPUBindGroupLayout;
    private readonly images: GPUBindGroupLayout;
    private readonly pipelines = new Map<string | number, GPURenderPipeline>();
    private readonly deferredBaseRequests = new Set<string | number>();
    private readonly linearMeshPipelines = Array.from({length: 2}, () => new Map<string | number, GPURenderPipeline | null>());
    private compilingLinearMesh = false;
    private readonly specializedPipelines = new Map<SpecializedEffectShader, Map<string | number, SpecializedPipeline>>();
    private repeatingMagnifiedMeshPipelines?: Map<SpecializedEffectShader, Map<string | number, SpecializedPipeline>>;
    private specializedModule?: GPUShaderModule;
    private repeatingMagnifiedMeshModule?: GPUShaderModule;
    private compilingSpecializedPipeline = false;
    private additiveSpritePipeline?: GPURenderPipeline | false;
    private readonly occlusionPipelines = new Map<string | number, GPURenderPipeline | null>();
    private occlusionModule?: GPUShaderModule;
    private compilingOcclusion = false;
    private readonly constants: GPUBuffer;
    private readonly uniforms: GPUBuffer;
    private readonly uniformData = new Uint32Array(512 * 1024);
    private readonly uniformBindingOffset = new Uint32Array(1);
    private uniformOffset = 0;
    private geometry!: GPUBuffer;
    private bytes!: Uint8Array;
    private geometryWords!: Uint32Array;
    private uploadBuffers?: MappedUploadBuffers;
    private byteOffset = 0;
    private uploadedBytes = 0;
    private collectColorWrites = false;
    private group!: GPUBindGroup;
    private readonly placeholder: GPUTexture;
    private readonly empty: GPUTextureView;
    private textures = new WeakMap<GPUTextureView, GPUBindGroup>();
    private frame!: Framebuffer;
    private encoder!: GPUCommandEncoder;
    private pass?: GPURenderPassEncoder;
    private depthCopied = false;
    private maskedFeedback?: {rect: Rect; mask: number; revision: number};
    private mirroredAlpha = false;
    private boundPipeline?: GPURenderPipeline;
    private boundImage?: GPUBindGroup;
    private scissorX = -1;
    private scissorY = 0;
    private scissorWidth = 0;
    private scissorHeight = 0;
    private stencilReference = -1;
    private blendConstant = -1;
    private indexStart = 0;
    private image!: GPUBindGroup;

    constructor(private device: GPUDevice, private stats: GpuStats, private scaler: TextureScaler) {
        this.canBufferTexturePlanes = device.features.has(primitiveIndexFeature);
        this.module = device.createShaderModule({label: 'PSP GE', code: geShader(this.canBufferTexturePlanes, this.dynamicEffects)});
        const vertex = GPUShaderStage.VERTEX, fragment = GPUShaderStage.FRAGMENT;
        this.inputs = device.createBindGroupLayout({entries: [
            {binding: 0, visibility: vertex | fragment, buffer: {hasDynamicOffset: true, minBindingSize: this.params.words.byteLength}},
            {binding: 1, visibility: this.canBufferTexturePlanes ? vertex | fragment : vertex, buffer: {type: 'read-only-storage'}},
            {binding: 2, visibility: vertex | fragment, buffer: {type: 'read-only-storage'}},
        ]});
        this.images = device.createBindGroupLayout({entries: [
            {binding: 0, visibility: fragment, texture: {}},
            {binding: 1, visibility: fragment, texture: {}},
            {binding: 2, visibility: fragment, texture: {sampleType: 'uint'}},
            {binding: 3, visibility: fragment, texture: {sampleType: 'depth'}},
        ]});
        this.layout = device.createPipelineLayout({bindGroupLayouts: [this.inputs, this.images]});
        const table = new Int32Array([...geReciprocalTable, ...geReciprocalSqrtTable].flat());
        this.constants = device.createBuffer({size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
        device.queue.writeBuffer(this.constants, 0, table);
        this.uniforms = device.createBuffer({size: this.uniformData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        this.allocate(4 * 1024 * 1024);
        this.placeholder = device.createTexture({size: [1,1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING});
        this.empty = this.placeholder.createView();
        stats.webgpuBufferCount += 3;
    }

    async validate() {
        const info = await this.module.getCompilationInfo();
        const errors = info.messages.filter(m => m.type === 'error');
        if (errors.length) throw new Error(errors.map(m => 'GE shader line ' + m.lineNum + ': ' + m.message).join('\n'));
    }

    private allocate(size: number) {
        this.geometry?.destroy();
        this.bytes = new Uint8Array(size);
        this.geometryWords = new Uint32Array(this.bytes.buffer);
        this.geometry = this.device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST});
        this.group = this.device.createBindGroup({layout: this.inputs, entries: [
            {binding: 0, resource: {buffer: this.uniforms, size: this.params.words.byteLength}},
            {binding: 1, resource: {buffer: this.geometry}},
            {binding: 2, resource: {buffer: this.constants}},
        ]});
    }

    private pipeline(state: PipelineState) {
        const key = pipelineKey(state);
        let pipeline = this.pipelines.get(key);
        if (!pipeline) {
            if (this.deferBaseFamilies && (state.shader === 'mesh' || state.shader === 'sprite') &&
                typeof this.device.createRenderPipelineAsync === 'function') {
                return this.deferredBasePipeline(state, key);
            }
            pipeline = this.createPipeline(state, key);
        }
        const effectPipeline = this.specializedEffectPipeline(state, key);
        if (this.dynamicEffects || effectPipeline) return effectPipeline ?? pipeline;
        if (state.shader !== 'mesh' || typeof this.device.createRenderPipelineAsync !== 'function') return pipeline;
        const sampling = this.params.linearMeshSampling();
        if (!sampling) return pipeline;
        const variants = this.linearMeshPipelines[sampling - 1];
        const specialized = variants.get(key);
        if (specialized) return specialized;
        // Draw with the existing pipeline while one mesh variant compiles.
        if (specialized === undefined && !this.compilingLinearMesh && !this.compilingSpecializedPipeline) {
            this.compilingLinearMesh = true;
            void this.device.createRenderPipelineAsync(this.pipelineDescriptor(state, sampling)).then(
                ready => { variants.set(key, ready); },
                () => { variants.set(key, null); },
            ).finally(() => { this.compilingLinearMesh = false; });
        }
        return pipeline;
    }

    private createPipeline(state: PipelineState, key: string | number) {
        const pipeline = this.device.createRenderPipeline(this.pipelineDescriptor(state));
        this.pipelines.set(key, pipeline);
        return pipeline;
    }

    private deferredBasePipeline(state: PipelineState, key: string | number) {
        // The general shader uses the same effects and fixed-function state.
        // Let the first frames use it before asking Chromium to compile variants.
        if (this.stats.presentedFrames >= baseFamilyWarmupFrames && !this.deferredBaseRequests.has(key) &&
            !this.compilingSpecializedPipeline && !this.compilingLinearMesh) {
            this.deferredBaseRequests.add(key);
            this.compilingSpecializedPipeline = true;
            void this.device.createRenderPipelineAsync(this.pipelineDescriptor(state)).then(ready => {
                this.pipelines.set(key, ready);
                this.deferredBaseRequests.delete(key);
            }, () => { /* Keep the general pipeline if compilation fails. */ })
                .finally(() => { this.compilingSpecializedPipeline = false; });
        }
        const fallback = {...state, shader: undefined};
        const fallbackKey = pipelineKey(fallback);
        return this.pipelines.get(fallbackKey) ?? this.createPipeline(fallback, fallbackKey);
    }

    private specializedEffectPipeline(state: PipelineState, key: string | number) {
        if (!this.frame || this.frame.ratio < 4 || typeof this.device.createRenderPipelineAsync !== 'function') return;
        const effects = this.params.effects;
        let shader: SpecializedEffectShader | undefined;
        if (this.dynamicEffects) {
            shader = litMeshShaders[effects];
            if (!shader && this.stats.presentedFrames >= additionalEffectWarmupFrames) {
                shader = effectShadersAfterWarmup[effects];
                // This sprite uses one linearly filtered level and no edge bias.
                if (effects === linearThroughSpriteEffects && this.params.linearMeshSampling() === 1) shader = 'throughLinearSprite';
            }
        } else if (!state.shader && effects === foggedProjectedAtlasSprite && this.stats.presentedFrames >= projectedAtlasWarmupFrames) {
            shader = 'foggedProjectedAtlasSprite';
        }
        if (!shader) return;
        const repeatingMagnified = (effects & Effect.Magnify) !== 0 && this.params.usesRepeatingXbrz4();
        const families = repeatingMagnified ? this.repeatingMagnifiedMeshPipelines ??= new Map() : this.specializedPipelines;
        let variants = families.get(shader);
        if (!variants) families.set(shader, variants = new Map());
        let variant = variants.get(key);
        if (!variant) {
            if (variants.size >= maxSpecializedPipelines) return;
            variants.set(key, variant = {draws: 0});
        }
        if (variant.pipeline) return variant.pipeline;
        if (variant.requested || ++variant.draws < specializedPipelineWarmupDraws || this.compilingSpecializedPipeline || this.compilingLinearMesh) return;

        // The general shader stays live while a repeatedly drawn material compiles.
        variant.requested = true;
        this.compilingSpecializedPipeline = true;
        this.device.pushErrorScope('validation');
        const module = !this.dynamicEffects ? this.module : this.specializedModule ??= this.device.createShaderModule({
            label: 'PSP GE specialized effects', code: geShader(this.canBufferTexturePlanes),
        });
        const fragment = repeatingMagnified ? this.repeatingMagnifiedMeshModule ??= this.device.createShaderModule({
            label: 'PSP GE lit xBRZ repeat', code: geShader(this.canBufferTexturePlanes, false, undefined, 'magnified-repeat'),
        }) : module;
        const descriptor = this.pipelineDescriptor({...state, shader}, 0, fragment);
        descriptor.vertex.module = module;
        const compiled = this.device.createRenderPipelineAsync(descriptor);
        const validation = this.device.popErrorScope();
        void Promise.all([compiled, validation]).then(
            ([pipeline, error]) => { if (!error) variant.pipeline = pipeline; },
            () => {},
        ).finally(() => { this.compilingSpecializedPipeline = false; });
    }

    get canPackAdditiveSprites() {
        return this.dynamicEffects && this.additiveSpritePipeline !== false &&
            typeof this.device.createRenderPipelineAsync === 'function';
    }

    prepareAdditiveSpritePipeline(state: PipelineState) {
        const current = this.additiveSpritePipeline;
        if (current !== undefined) return current || undefined;
        this.additiveSpritePipeline = false;

        this.device.pushErrorScope('validation');
        const module = this.device.createShaderModule({
            label: 'PSP GE additive sprites', code: geShader(false, false, undefined, 'general', true),
        });
        const descriptor = this.pipelineDescriptor(state, 0, module);
        descriptor.vertex.module = module;
        descriptor.vertex.constants = {effectMask: 0, requiredEffects: solidThroughSpriteEffects};
        const compiled = this.device.createRenderPipelineAsync(descriptor);
        const validation = this.device.popErrorScope();
        void Promise.all([compiled, validation]).then(
            ([pipeline, error]) => { this.additiveSpritePipeline = !error && pipeline; },
            () => { this.additiveSpritePipeline = false; },
        );
    }

    private occlusionPipeline(state: PipelineState, rect: Rect) {
        // The extra depth copy is worthwhile only for large blends at high render scales.
        const frame = this.frame;
        const depthCompare = this.dynamicEffects ? 'less-equal' : 'greater-equal';
        if (frame.ratio < 4 || !state.blend || !state.writeMask || state.depthWriteEnabled ||
            state.depthCompare !== depthCompare || state.stencilWriteMask || frame.stencilLoadPending ||
            (!this.dynamicEffects && this.params.effects !== foggedProjectedAtlasSprite) ||
            !(this.params.effects & Effect.Depth) || rect.width < frame.width / 2 || rect.height < frame.height / 2 ||
            typeof this.device.createRenderPipelineAsync !== 'function') return;
        const key = pipelineKey(state);
        const ready = this.occlusionPipelines.get(key);
        if (ready) return ready;
        if (ready === null || this.compilingOcclusion || this.occlusionPipelines.size >= maxOcclusionPipelines) return;
        this.device.pushErrorScope('validation');
        const module = this.occlusionModule ??= this.device.createShaderModule({
            label: 'PSP GE occlusion-tested blend', code: geShader(this.canBufferTexturePlanes, this.dynamicEffects, depthCompare),
        });
        this.compilingOcclusion = true;
        this.occlusionPipelines.set(key, null);
        const shaderState: PipelineState = this.dynamicEffects ? state : {...state, shader: 'foggedProjectedAtlasSprite'};
        const pipeline = this.device.createRenderPipelineAsync(this.pipelineDescriptor(shaderState, 0, module));
        const validation = this.device.popErrorScope();
        void Promise.all([pipeline, validation]).then(
            ([compiled, error]) => { if (!error) this.occlusionPipelines.set(key, compiled); },
            () => {},
        ).finally(() => { this.compilingOcclusion = false; });
    }

    private pipelineDescriptor(state: PipelineState, linearMeshSampling = 0, fragmentModule = this.module): GPURenderPipelineDescriptor {
        const {topology, cullMode, blend, writeMask, stencil, shader, ...depth} = state;
        const color = pipelineColorBlend(blend);
        const base = shader && shaderVariants[shader].constants;
        const constants = linearMeshSampling ? {...base, linearMeshSampling} : base;
        return {
            label: `${fragmentModule?.label || 'PSP GE'} / ${shader ?? 'general'}${linearMeshSampling ? ' / linear ' + linearMeshSampling : ''}`,
            layout: this.layout, vertex: {module: this.module, entryPoint: 'vertexMain', constants},
            fragment: {module: fragmentModule, entryPoint: 'fragmentMain', constants, targets: [{
                format: 'rgba8unorm', writeMask, blend: color && {color, alpha: {}},
            }]},
            primitive: {topology, cullMode},
            depthStencil: {format: depthFormat, stencilFront: stencil, stencilBack: stencil, ...depth},
        };
    }

    begin(frame: Framebuffer, collectColorWrites = this.collectColorWrites) {
        if (this.frame !== frame) this.textures = new WeakMap();
        this.depthCopied = false;
        this.maskedFeedback = undefined;
        this.frame = frame;
        this.collectColorWrites = collectColorWrites;
        this.encoder = this.device.createCommandEncoder();
        this.byteOffset = this.uploadedBytes = this.uniformOffset = 0;
    }

    selectTarget(state: GpuState, writesDepth: boolean, pageX?: number) {
        this.frame.select(state, writesDepth, this.encoder, pageX, false);
    }

    residentTexture(source: ResidentFramebufferTexture) {
        if (source.view) return source.view;
        this.endPass();
        return source.upload(this.device, this.encoder, this.stats);
    }

    load(vertices: ArrayBufferView, indices: Uint32Array, planes: Int32Array | undefined, image = this.empty) {
        const required = ((vertices.byteLength + 3) & ~3) + indices.byteLength + (planes?.byteLength ?? 0);
        if (this.byteOffset + required > this.bytes.length) {
            this.submit();
            this.begin(this.frame);
            if (required > this.bytes.length) this.allocate(required);
        }
        const start = this.append(vertices);
        const plane = planes ? this.append(planes) / 4 : 0;
        this.indexStart = this.append(indices) / 4;
        let group = this.textures.get(image);
        if (!group) {
            group = this.device.createBindGroup({layout: this.images, entries: [
                {binding: 0, resource: image},
                {binding: 1, resource: this.frame.previousColor.createView()},
                {binding: 2, resource: this.frame.previousDepth.createView({aspect: 'stencil-only'})},
                {binding: 3, resource: this.frame.previousDepth.createView({aspect: 'depth-only'})},
            ]});
            this.textures.set(image, group);
        }
        this.image = group;
        return {start, plane, indexStart: this.indexStart};
    }

    private append(view: ArrayBufferView) {
        const start = this.byteOffset;
        if (view instanceof Uint8Array) this.bytes.set(view, start);
        else if (view instanceof Uint32Array) this.geometryWords.set(view, start >>> 2);
        else this.bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), start);
        this.byteOffset += (view.byteLength + 3) & ~3;
        return start;
    }

    private endPass() {
        this.pass?.end();
        this.pass = undefined;
    }

    private beginPass() {
        const pass = this.encoder.beginRenderPass(this.frame.pass);
        pass.setIndexBuffer(this.geometry, 'uint32');
        this.boundPipeline = undefined;
        this.boundImage = undefined;
        this.scissorX = this.stencilReference = this.blendConstant = -1;
        return this.pass = pass;
    }

    feedback(rect: Rect, stencil: boolean, preservedMask = 0) {
        const frame = this.frame;
        const cached = this.maskedFeedback;
        if (cached && !stencil && cached.mask === preservedMask && cached.revision === frame.colorRevision &&
            rect.x >= cached.rect.x && rect.y >= cached.rect.y &&
            rect.x + rect.width <= cached.rect.x + cached.rect.width &&
            rect.y + rect.height <= cached.rect.y + cached.rect.height) return;
        this.endPass();
        if (this.collectColorWrites) frame.ensureColorRows(rect.y, rect.height, this.encoder);
        const origin = [rect.x, rect.y];
        this.encoder.copyTextureToTexture({texture: frame.color, origin}, {texture: frame.previousColor, origin}, [rect.width,rect.height]);
        this.maskedFeedback = !stencil && preservedMask ? {rect, mask: preservedMask, revision: frame.colorRevision} : undefined;
        if (stencil) this.copyDepthStencil(true);
    }

    copyDepthStencil(needStencil = false) {
        // The current target's depth remains valid across read-only draws.
        // Stencil can change on either depth outcome and must be copied afresh.
        if (!needStencil && this.depthCopied) return;
        this.endPass();
        const frame = this.frame;
        if (needStencil) frame.ensureStencil(this.encoder);
        this.encoder.copyTextureToTexture({texture: frame.depth}, {texture: frame.previousDepth}, [frame.width,frame.height]);
        this.depthCopied = true;
    }

    draw(state: PipelineState, rect: Rect, first: number, count: number, reference: number, blendConstant?: number,
         pullStrip = false, writtenRows = rect, preservedMask = 0, additiveSprites?: GPURenderPipeline) {
        if (this.maskedFeedback && count && (state.writeMask & 7) && this.maskedFeedback.mask !== preservedMask) {
            this.maskedFeedback = undefined;
        }
        const stencil = state.stencil;
        const writesStencil = !!(count && state.stencilWriteMask && stencil &&
            ((stencil.failOp && stencil.failOp !== 'keep') ||
                (stencil.depthFailOp && stencil.depthFailOp !== 'keep') ||
                (stencil.passOp && stencil.passOp !== 'keep')));
        if (this.frame.stencilLoadPending &&
            (writesStencil || (stencil?.compare && stencil.compare !== 'always') || (state.writeMask & 8))) {
            this.endPass();
            this.frame.ensureStencil(this.encoder);
        }
        const occlusion = this.occlusionPipeline(state, rect);
        if (occlusion) this.copyDepthStencil();
        const mirrorStencil = readsDestinationAlpha(state.blend);
        // A mirrored draw leaves alpha synchronized across its scissor. The
        // following draw can reuse it anywhere inside that rectangle.
        const seedAlpha = mirrorStencil && (!this.pass || !this.mirroredAlpha ||
            rect.x < this.scissorX || rect.y < this.scissorY ||
            rect.x + rect.width > this.scissorX + this.scissorWidth ||
            rect.y + rect.height > this.scissorY + this.scissorHeight);
        if (seedAlpha) this.endPass();
        this.mirroredAlpha = mirrorStencil;
        if (state.depthWriteEnabled) this.depthCopied = false;
        if (this.collectColorWrites && count) {
            // Restore the scissor once while GPU copies are still possible. A later
            // overlapping draw may need more rows after the render pass has begun.
            this.frame.ensureColorRows(rect.y, rect.height, this.pass ? undefined : this.encoder);
            if (state.writeMask || (state.stencil && state.stencilWriteMask)) {
                this.frame.markColorRows(writtenRows.y, writtenRows.height, writtenRows.x + writtenRows.width);
            }
        }
        // The binding spans the entire struct. Leave room for its unused
        // tail even when the draw uploads only the fields it reads.
        if (this.uniformOffset + this.params.words.byteLength > this.uniforms.size) {
            this.submit();
            this.encoder = this.device.createCommandEncoder();
            this.uniformOffset = 0;
        }
        if (seedAlpha) this.frame.copyStencilToAlpha(this.encoder, rect);
        if (writesStencil) this.frame.markStencilWritten();
        const words = this.params.packedWords(Effect.Lighting, Effect.Environment);
        this.uniformData.set(words, this.uniformOffset / 4);
        const pass = this.pass ?? this.beginPass();
        const pipeline = additiveSprites ?? occlusion ?? this.pipeline(state);
        if (pipeline !== this.boundPipeline) {
            pass.setPipeline(pipeline);
            this.boundPipeline = pipeline;
        }
        const {x, y, width, height} = rect;
        if (x !== this.scissorX || y !== this.scissorY || width !== this.scissorWidth || height !== this.scissorHeight) {
            pass.setScissorRect(x, y, width, height);
            this.scissorX = x;
            this.scissorY = y;
            this.scissorWidth = width;
            this.scissorHeight = height;
        }
        if (reference !== this.stencilReference) {
            pass.setStencilReference(reference);
            this.stencilReference = reference;
        }
        if (blendConstant !== undefined && blendConstant !== this.blendConstant) {
            pass.setBlendConstant([(blendConstant & 255) / 255, ((blendConstant >>> 8) & 255) / 255,
                ((blendConstant >>> 16) & 255) / 255, 1]);
            this.blendConstant = blendConstant;
        }
        this.uniformBindingOffset[0] = this.uniformOffset;
        pass.setBindGroup(0, this.group, this.uniformBindingOffset, 0, 1);
        if (this.image !== this.boundImage) {
            pass.setBindGroup(1, this.image);
            this.boundImage = this.image;
        }
        const instances = state.topology === 'point-list' ? this.frame.ratio ** 2 : 1;
        if (state.expandLines) pass.draw(Math.floor(count / 2) * 6, 1, first * 3);
        else if (pullStrip) pass.draw((count - 2) * 3);
        else pass.drawIndexed(count, instances, this.indexStart + first);
        this.uniformOffset = (this.uniformOffset + words.byteLength + 255) & ~255;
    }

    private acquireUpload(size: number) {
        let pool: MappedUploadBuffers | undefined;
        const capacity = Math.min(this.device.limits.maxBufferSize,
            Math.ceil(size / mappedUploadThreshold) * mappedUploadThreshold);
        if (capacity <= maxReusableUploadSize) {
            pool = this.uploadBuffers ??= {owned: new Set(), ready: [], bytes: 0};
            const ready = pool.ready;
            let best = -1;
            for (let index = 0; index < ready.length; index++) {
                if (ready[index].size >= size && (best === -1 || ready[index].size < ready[best].size)) best = index;
            }
            if (best !== -1) return ready.splice(best, 1)[0];

            while (pool.owned.size >= maxRetainedUploads || pool.bytes + capacity > maxRetainedUploadBytes) {
                const undersized = ready.shift();
                if (!undersized) {
                    pool = undefined;
                    break;
                }
                this.destroyUpload(undersized);
            }
        }
        const staging = this.device.createBuffer({
            size: pool ? capacity : size,
            usage: GPUBufferUsage.COPY_SRC | (pool ? GPUBufferUsage.MAP_WRITE : 0),
            mappedAtCreation: true,
        });
        if (pool) {
            pool.owned.add(staging);
            pool.bytes += capacity;
            this.stats.webgpuBufferCount++;
        }
        return staging;
    }

    private destroyUpload(staging: GPUBuffer) {
        const pool = this.uploadBuffers;
        if (pool?.owned.delete(staging)) {
            pool.bytes -= staging.size;
            this.stats.webgpuBufferCount--;
        }
        staging.destroy();
    }

    private recycleUpload(staging: GPUBuffer) {
        const pool = this.uploadBuffers;
        if (!pool?.owned.has(staging)) {
            staging.destroy();
            return;
        }
        // The map becomes available after the queue finishes reading this buffer.
        void staging.mapAsync(GPUMapMode.WRITE).then(() => {
            if (pool.owned.has(staging)) pool.ready.push(staging);
        }, () => {
            if (pool.owned.has(staging)) this.destroyUpload(staging);
        });
    }

    private mapUpload(geometryBytes: number) {
        const size = geometryBytes + this.uniformOffset;
        // On WebKit, getMappedRange can block behind earlier GPU pipeline work.
        if (this.webKit || size < mappedUploadThreshold || size > this.device.limits.maxBufferSize) return;
        let staging: GPUBuffer | undefined;
        try {
            staging = this.acquireUpload(size);
            const bytes = new Uint8Array(staging.getMappedRange(0, size));
            if (geometryBytes) bytes.set(this.bytes.subarray(this.uploadedBytes, this.byteOffset));
            if (this.uniformOffset) {
                bytes.set(new Uint8Array(this.uniformData.buffer, this.uniformData.byteOffset, this.uniformOffset), geometryBytes);
            }
            staging.unmap();
            return staging;
        } catch (error) {
            if (staging) this.destroyUpload(staging);
            if (!(error instanceof RangeError ||
                (error instanceof DOMException && error.name === 'OperationError'))) throw error;
            // A failed mapping can still use the queue's upload path.
        }
    }

    submit(present = false, readback = false) {
        this.endPass();
        if (readback) this.frame.stage(this.encoder, true);
        if (present) this.frame.present(this.encoder);
        const queue = this.device.queue;
        // A uniform wrap starts another encoder but keeps the same append-only
        // geometry buffer. Earlier ranges are already available on this queue.
        const added = this.byteOffset - this.uploadedBytes;
        const staging = this.mapUpload(added);
        let submitted = false;
        try {
            const commands: GPUCommandBuffer[] = [];
            if (staging) {
                const upload = this.device.createCommandEncoder();
                if (added) upload.copyBufferToBuffer(staging, 0, this.geometry, this.uploadedBytes, added);
                if (this.uniformOffset) upload.copyBufferToBuffer(staging, added, this.uniforms, 0, this.uniformOffset);
                commands.push(upload.finish());
            } else {
                if (added) queue.writeBuffer(this.geometry, this.uploadedBytes, this.bytes, this.uploadedBytes, added);
                if (this.uniformOffset) queue.writeBuffer(this.uniforms, 0, this.uniformData, 0, this.uniformOffset / 4);
            }
            this.uploadedBytes = this.byteOffset;
            this.stats.webgpuUploadBytes += added + this.uniformOffset;
            // Copy new uploads first, then filter textures and draw the batches
            // that sample them, including when a geometry buffer fills mid-list.
            const scaling = this.scaler.finish();
            if (scaling) commands.push(scaling);
            commands.push(this.encoder.finish());
            queue.submit(commands);
            submitted = true;
        } finally {
            if (staging) {
                if (submitted) this.recycleUpload(staging);
                else this.destroyUpload(staging);
            }
        }
    }

    dispose() {
        if (this.uploadBuffers) {
            this.uploadBuffers.ready.length = 0;
            for (const staging of this.uploadBuffers.owned) this.destroyUpload(staging);
        }
        this.uniforms.destroy();
        this.geometry.destroy();
        this.constants.destroy();
        this.placeholder.destroy();
        this.stats.webgpuBufferCount -= 3;
    }
}
