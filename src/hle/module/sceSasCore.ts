import {BOOL, I32, nativeFunction, PTR, THREAD, U32} from '../utils';
import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {Sample} from "../../core/audio";
import {Memory} from "../../core/memory";
import {pspModelForMemory} from "../../core/psp_model";
import {SasNoise} from "../../core/sas_noise";
import {SasReverb} from "../../core/sas_reverb";
import {VagSoundSource} from "../../format/vag";
import {AcceptCallbacks} from "../../global/utils";
import {Thread} from "../manager/thread";
import {SasAtrac3Source} from "./SasAtrac3Source";
import {registerStateTypes} from "../../global/state_callback";
import {MeClockCommand, sceMePower_driver} from './sceMePower';

const PSP_SAS_VOL_MAX = 0x1000;
const PSP_SAS_PITCH_BASE = 0x1000;
const PSP_SAS_PITCH_MAX = 0x4000;
const PSP_SAS_SAMPLE_RATE = 44100;
const PSP_SAS_VOICES_MAX = 32;
const PSP_SAS_ENVELOPE_HEIGHT_MAX = 0x40000000;
const SAS_VOICE_SETTINGS_OFFSET = 20 + 24;
const SAS_VOICE_STRIDE = 56;
const SAS_ENVELOPE_SETTINGS_SIZE = 24;

export class sceSasCore {
	private core = new SasCore();
	private coreAddress?: number;

	constructor(private context: EmulatorContext) {
	}

	@nativeFunction(0x42778A9F, 150)
    @U32 __sceSasInit(@I32 sasCorePointer: number, @I32 grainSamples: number, @I32 maxVoices: number, @I32 outputMode: number, @I32 sampleRate: number) {
		if ((sasCorePointer & 0x3f) !== 0 || !this.context.memory.isValidAddress(sasCorePointer)) return SceKernelErrors.ERROR_SAS_INVALID_ADDRESS;
		if (maxVoices < 1 || maxVoices > PSP_SAS_VOICES_MAX) return SceKernelErrors.ERROR_SAS_INVALID_MAX_VOICES;
		if (!this.validGrain(grainSamples)) return SceKernelErrors.ERROR_SAS_INVALID_GRAIN;
		if (!this.validOutputMode(outputMode)) return SceKernelErrors.ERROR_SAS_INVALID_OUTPUT_MODE;
		if (sampleRate !== PSP_SAS_SAMPLE_RATE) return SceKernelErrors.ERROR_SAS_INVALID_SAMPLE_RATE;

		this.core = new SasCore();
		this.coreAddress = sasCorePointer & Memory.MASK;
		this.core.grainSamples = grainSamples;
		this.core.outputMode = outputMode;
		for (const voice of this.core.voices) this.writeEnvelopeSettings(sasCorePointer, voice);
		return 0;
	}

	private validGrain(samples: number) { return samples >= 0x40 && samples <= 0x800 && (samples & 0x1f) === 0; }
	private validOutputMode(mode: number) { return mode === OutputMode.STEREO || mode === OutputMode.MULTICHANNEL; }

	@nativeFunction(0xBD11B7C2, 150)
    @U32 __sceSasGetGrain(@I32 sasCorePointer: number) {
		return this.core.grainSamples;
	}

	@nativeFunction(0xD1E0A01E, 150)
    @U32 __sceSasSetGrain(@I32 sasCorePointer: number, @I32 grainSamples: number) {
		if (!this.validGrain(grainSamples)) return SceKernelErrors.ERROR_SAS_INVALID_GRAIN;
		this.core.grainSamples = grainSamples;
		return 0;
	}

	@nativeFunction(0xE175EF66, 150)
    @U32 __sceSasGetOutputmode(@I32 sasCorePointer: number) {
		return this.core.outputMode;
	}

	@nativeFunction(0xE855BF76, 150)
    @U32 __sceSasSetOutputmode(@I32 sasCorePointer: number, @I32 outputMode: OutputMode) {
		if (!this.validOutputMode(outputMode)) return SceKernelErrors.ERROR_SAS_INVALID_OUTPUT_MODE;
		this.core.outputMode = outputMode;
		return 0;
	}

	@nativeFunction(0x99944089, 150)
    @U32 __sceSasSetVoice(@I32 sasCorePointer: number, @I32 voiceId: number, @U32 address: number, @I32 bytes: number, @I32 loop: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		if (voice.source instanceof SasAtrac3Source) return SceKernelErrors.ERROR_SAS_ATRAC3_ALREADY_SET;
		if (bytes === 0 || (bytes & 15) !== 0) return SceKernelErrors.ERROR_SAS_INVALID_ADPCM_SIZE;
		if (loop !== 0 && loop !== 1) return SceKernelErrors.ERROR_SAS_INVALID_LOOP_POS;
		const memory = this.context.memory;
		if (!memory.isValidAddress(address)) return 0;
		const length = Math.max(0, Math.min(bytes, memory.availableAfterAddress(address))) & ~15;
		const stream = memory.getPointerStream(address, length);
		if (stream && stream !== Stream.INVALID) voice.setSource(VagSoundSource.fromSasBlocks(stream, loop !== 0));
		return 0;
	}

	@nativeFunction(0xE1CD9561, 150)
    @U32 __sceSasSetVoicePCM(@I32 sasCorePointer: number, @I32 voiceId: number, @U32 address: number, @I32 samples: number, @I32 loop: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		if (voice.source instanceof SasAtrac3Source) return SceKernelErrors.ERROR_SAS_ATRAC3_ALREADY_SET;
		if (samples <= 0 || samples > 0x10000) return SceKernelErrors.ERROR_SAS_INVALID_SIZE;
		if (loop >= samples) return SceKernelErrors.ERROR_SAS_INVALID_LOOP_POS;
		const memory = this.context.memory;
		if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < samples * 2) return 0;
		const stream = memory.getPointerStream(address, samples * 2);
		if (stream && stream !== Stream.INVALID) voice.setSource(new PcmSoundSource(stream, loop));
		return 0;
	}

	@nativeFunction(0x4AA9EAD6, 150)
    @U32 __sceSasSetVoiceATRAC3(@U32 core: number, @I32 voiceId: number, @U32 atracContext: number) {
		const voice = this.core.voices[voiceId];
		if (!voice) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (voice.source instanceof SasAtrac3Source) return SceKernelErrors.ERROR_SAS_ATRAC3_ALREADY_SET;
		const source = this.context.atrac?.createSasSource(atracContext);
		if (!source) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		voice.setSource(source);
		this.writeAtracVoicePointer(core, voiceId, atracContext);
		return 0;
	}

	@nativeFunction(0x7497EA85, 150)
    @U32 __sceSasConcatenateATRAC3(@U32 core: number, @I32 voiceId: number, @U32 data: number, @I32 size: number) {
		const voice = this.core.voices[voiceId];
		if (!voice) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		return voice.source instanceof SasAtrac3Source
			? voice.source.concatenate(data, size) : SceKernelErrors.ERROR_SAS_ATRAC3_NOT_SET;
	}

	@nativeFunction(0xF6107F00, 150)
    @U32 __sceSasUnsetATRAC3(@U32 core: number, @I32 voiceId: number) {
		const voice = this.core.voices[voiceId];
		if (!voice) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (!(voice.source instanceof SasAtrac3Source)) return SceKernelErrors.ERROR_SAS_ATRAC3_NOT_SET;
		voice.setSource(null);
		voice.on = voice.playing = voice.paused = false;
		voice.envelope.end();
		this.writeAtracVoicePointer(core, voiceId, 0);
		return 0;
	}

	private writeAtracVoicePointer(core: number, voiceId: number, address: number) {
		const memory = this.context.memory;
		const slot = core + 20 + voiceId * SAS_VOICE_STRIDE;
		if (memory.isValidAddress(slot) && memory.availableAfterAddress(slot) >= 4) memory.writeInt32(slot, address);
	}

	@nativeFunction(0x50A14DFC, 150)
    @U32 __sceSasCoreWithMix(@I32 sasCorePointer: number, @PTR sasOut: Stream, @I32 leftVolume: number, @I32 rightVolume: number, @THREAD thread: Thread) {
		return this.mixGrain(sasOut, leftVolume, rightVolume, thread, true);
	}

	@nativeFunction(0xA3589D81, 150)
    @U32 __sceSasCore(@I32 sasCorePointer: number, @PTR sasOut: Stream, @THREAD thread: Thread) {
		return this.mixGrain(sasOut, PSP_SAS_VOL_MAX, PSP_SAS_VOL_MAX, thread, false);
	}

	private mixGrain(output: Stream, leftVolume: number, rightVolume: number, thread: Thread, withMix: boolean) {
		if (!output || output === Stream.INVALID || output.available < this.core.outputBytes) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		if (withMix && this.core.outputMode === OutputMode.MULTICHANNEL) return SceKernelErrors.ERROR_BAD_ARGUMENT;
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const microseconds = this.core.estimateMixDuration();
		this.core.mix(output, withMix, leftVolume, rightVolume);
		return thread.delay(microseconds, AcceptCallbacks.NO);
	}

	mixMediaEngineGrain(core: number, output: number, withMix: boolean, left: number, right: number, thread: Thread) {
		const {memory} = this.context;
		if (this.core.grainSamples === 0) return SceKernelErrors.ERROR_SAS_NOT_INIT;
		if ((core & 63) !== 0 || !memory.isValidRange(core, 4)) return SceKernelErrors.ERROR_SAS_INVALID_ADDRESS;
		if (!memory.isValidRange(output, this.core.outputBytes)) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		return this.mixGrain(memory.getPointerStream(output, this.core.outputBytes)!, left, right, thread, withMix);
	}

	@nativeFunction(0x68A46B95, 150)
    @U32 __sceSasGetEndFlag(@I32 sasCorePointer: number) {
		return this.core.endFlags;
	}

	@nativeFunction(0x33D4AB37, 150)
    @U32 __sceSasRevType(@I32 sasCorePointer: number, @I32 waveformEffectType: WaveformEffectType) {
		if (waveformEffectType < WaveformEffectType.OFF || waveformEffectType > WaveformEffectType.PIPE) return SceKernelErrors.ERROR_SAS_INVALID_FX_TYPE;
		this.core.reverb.setPreset(waveformEffectType);
		return 0;
	}

	@nativeFunction(0xF983B186, 150)
    @U32 __sceSasRevVON(@I32 sasCorePointer: number, @BOOL waveformEffectIsDry: boolean, @BOOL waveformEffectIsWet: boolean) {
		this.core.waveformEffectIsDry = waveformEffectIsDry;
		this.core.waveformEffectIsWet = waveformEffectIsWet;
		return 0;
	}

	@nativeFunction(0xD5A229C9, 150)
    @U32 __sceSasRevEVOL(@I32 sasCorePointer: number, @I32 leftVolume: number, @I32 rightVolume: number) {
		if (leftVolume < 0 || leftVolume > PSP_SAS_VOL_MAX || rightVolume < 0 || rightVolume > PSP_SAS_VOL_MAX) {
			return SceKernelErrors.ERROR_SAS_INVALID_FX_VOLUME_VAL;
		}
		this.core.wetVolumeLeft = leftVolume;
		this.core.wetVolumeRight = rightVolume;
		return 0;
	}

	private hasSasCoreVoice(sasCorePointer: number, voiceId: number) {
		return this.core.voices[voiceId] != null;
	}

	private getSasCoreVoice(sasCorePointer: number, voiceId: number) {
		return this.core.voices[voiceId];
	}

	@nativeFunction(0x019B25EB, 150)
    @U32 __sceSasSetADSR(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 flags: number, @I32 attackRate: number, @I32 decayRate: number, @I32 sustainRate: number, @I32 releaseRate: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		const rates = [attackRate, decayRate, sustainRate, releaseRate];
		if (rates.some((rate, index) => (flags & (1 << index)) && rate < 0)) return SceKernelErrors.ERROR_SAS_INVALID_ADSR_VAL;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		rates.forEach((rate, index) => { if (flags & (1 << index)) voice.envelope.rates[index] = rate; });
		this.writeEnvelopeSettings(sasCorePointer, voice);
		return 0;
	}

	@nativeFunction(0x9EC3676A, 150)
    @U32 __sceSasSetADSRmode(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 flags: number, @I32 attackCurveMode: AdsrCurveMode, @I32 decayCurveMode: AdsrCurveMode, @I32 sustainCurveMode: AdsrCurveMode, @I32 releaseCurveMode: AdsrCurveMode) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		const curves = [attackCurveMode, decayCurveMode, sustainCurveMode, releaseCurveMode].map(mode => mode & 0x7fffffff);
		const invalid = curves.some((mode, index) => (flags & (1 << index)) !== 0 &&
			(mode > AdsrCurveMode.DIRECT || (index !== EnvelopePhase.Sustain && (mode & 1) !== Number(index !== EnvelopePhase.Attack))));
		if (invalid) return SceKernelErrors.ERROR_SAS_INVALID_ADSR_CURVE_MODE;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		curves.forEach((mode, index) => { if (flags & (1 << index)) voice.envelope.curves[index] = mode; });
		this.writeEnvelopeSettings(sasCorePointer, voice);
		return 0;
	}

	@nativeFunction(0xA0CF2FA4, 150)
    @U32 __sceSasSetKeyOff(@I32 sasCorePointer: number, @I32 voiceId: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		if (voice.paused || !voice.on) return SceKernelErrors.ERROR_SAS_VOICE_PAUSED;
		voice.keyOff();
		return 0;
	}

	@nativeFunction(0x76F01ACA, 150)
    @U32 __sceSasSetKeyOn(@I32 sasCorePointer: number, @I32 voiceId: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		if (voice.paused || voice.on) return SceKernelErrors.ERROR_SAS_VOICE_PAUSED;
		voice.keyOn();
		return 0;
	}

	@nativeFunction(0x74AE582A, 150)
    @U32 __sceSasGetEnvelopeHeight(@I32 sasCorePointer: number, @I32 voiceId: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        return voice.envelope.height;
	}

	@nativeFunction(0x5F9529F6, 150)
    @U32 __sceSasSetSL(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 sustainLevel: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		voice.envelope.sustainLevel = sustainLevel;
		this.writeEnvelopeSettings(sasCorePointer, voice);
		return 0;
	}

	@nativeFunction(0x787D04D5, 150)
    @U32 __sceSasSetPause(@I32 sasCorePointer: number, @I32 voiceBits: number, @BOOL pause: boolean) {
		this.core.voices.forEach((voice) => {
			if (voiceBits & (1 << voice.index)) {
				voice.paused = pause;
			}
		});
		return 0;
	}

	@nativeFunction(0x2C8E6AB3, 150)
    @U32 __sceSasGetPauseFlag(@I32 sasCorePointer: number) {
        let voiceBits = 0;
        this.core.voices.forEach((voice) => {
			voiceBits |= (voice.paused ? 1 : 0) << voice.index;
		});
		return voiceBits;
	}

	@nativeFunction(0x07F58C24, 150)
    @U32 __sceSasGetAllEnvelopeHeights(@I32 sasCorePointer: number, @PTR heightPtr: Stream) {
		if (!heightPtr || heightPtr.available < this.core.voices.length * 4) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		this.core.voices.forEach((voice) => {
			heightPtr.writeInt32(voice.envelope.height);
		});
		return 0;
	}

	@nativeFunction(0xB7660A23, 150)
    @U32 __sceSasSetNoise(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 noiseFrequency: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (noiseFrequency < 0 || noiseFrequency >= 64) return SceKernelErrors.ERROR_SAS_INVALID_NOISE_CLOCK;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		if (voice.source instanceof SasNoise) voice.source.frequency = noiseFrequency;
		else voice.setSource(new SasNoise(noiseFrequency));
		return 0;
	}

	@nativeFunction(0xA232CBE6, 150, {disableInsideInterrupt: true})
	@U32 __sceSasSetTrianglarWave(@U32 core: number, @I32 voice: number, @I32 shape: number) {
		return this.setWave(core, voice, shape, WaveShape.Triangle);
	}

	@nativeFunction(0xD5EBBBCD, 150, {disableInsideInterrupt: true})
	@U32 __sceSasSetSteepWave(@U32 core: number, @I32 voice: number, @I32 duty: number) {
		return this.setWave(core, voice, duty, WaveShape.Pulse);
	}

	private setWave(core: number, voiceId: number, duty: number, shape: WaveShape) {
		if ((core & 63) || !this.context.memory.isValidAddress(core)) return SceKernelErrors.ERROR_SAS_INVALID_ADDRESS;
		if (!this.core.grainSamples || (this.coreAddress !== undefined && this.coreAddress !== (core & Memory.MASK))) {
			return SceKernelErrors.ERROR_SAS_NOT_INIT;
		}
		const voice = this.core.voices[voiceId];
		if (!voice) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (voice.source instanceof SasAtrac3Source) return SceKernelErrors.ERROR_SAS_ATRAC3_ALREADY_SET;
		if (duty < 0 || duty > 100) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		if (voice.source instanceof SasWave && voice.source.shape === shape) voice.source.duty = duty;
		else voice.setSource(new SasWave(shape, duty));
		return 0;
	}

	@nativeFunction(0x440CA7D8, 150)
    @U32 __sceSasSetVolume(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 leftVolume: number, @I32 rightVolume: number, @I32 effectLeftVol: number, @I32 effectRightVol: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        leftVolume = Math.abs(leftVolume);
		rightVolume = Math.abs(rightVolume);
		effectLeftVol = Math.abs(effectLeftVol);
		effectRightVol = Math.abs(effectRightVol);

		if (leftVolume > PSP_SAS_VOL_MAX || rightVolume > PSP_SAS_VOL_MAX || effectLeftVol > PSP_SAS_VOL_MAX || effectRightVol > PSP_SAS_VOL_MAX) {
			return SceKernelErrors.ERROR_SAS_INVALID_VOLUME_VAL;
		}

		voice.leftVolume = leftVolume;
		voice.rightVolume = rightVolume;
		voice.effectLeftVolume = effectLeftVol;
		voice.effectRightVolume = effectRightVol;

		return 0;
	}

	@nativeFunction(0xAD84D37F, 150)
    @U32 __sceSasSetPitch(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 pitch: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        if (pitch < 0 || pitch > PSP_SAS_PITCH_MAX) return SceKernelErrors.ERROR_SAS_INVALID_PITCH_VAL;
		voice.pitch = pitch;

		return 0;
	}

	@nativeFunction(0x267A6DD2, 150)
    @U32 __sceSasRevParam(@I32 sasCorePointer: number, @I32 delay: number, @I32 feedback: number) {
		if (delay < 0 || delay >= 128) return SceKernelErrors.ERROR_SAS_INVALID_FX_DELAY;
		if (feedback < 0 || feedback >= 128) return SceKernelErrors.ERROR_SAS_INVALID_FX_FEEDBACK;
		this.core.reverb.setParameters(delay, feedback);
		return 0;
	}

	@nativeFunction(0xCBCD4F79, 150)
    @U32 __sceSasSetSimpleADSR(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 env1Bitfield: number, @I32 env2Bitfield: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (env2Bitfield & 0x2000) return SceKernelErrors.ERROR_SAS_INVALID_ADSR_CURVE_MODE;
		const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
		voice.envelope.configureSimple(env1Bitfield, env2Bitfield);
		this.writeEnvelopeSettings(sasCorePointer, voice);
		return 0;
	}

	private writeEnvelopeSettings(core: number, voice: Voice) {
		const memory = this.context.memory;
		const address = (core + SAS_VOICE_SETTINGS_OFFSET + voice.index * SAS_VOICE_STRIDE) >>> 0;
		if (!memory.isValidAddress(core) || !memory.isValidAddress(address) || memory.availableAfterAddress(address) < SAS_ENVELOPE_SETTINGS_SIZE) return;
		const output = memory.getPointerStream(address, SAS_ENVELOPE_SETTINGS_SIZE)!;
		const envelope = voice.envelope;
		for (const rate of envelope.rates) output.writeInt32(rate);
		output.writeInt32(envelope.sustainLevel);
		for (const curve of envelope.curves) output.writeInt8(curve);
	}
}

export class sceMeCore_driver {
	constructor(private readonly context: EmulatorContext) { }

	private get mePower() { return this.context.moduleManager.getByName('sceMePower_driver').getInstance(sceMePower_driver)!; }

	@nativeFunction(0x47DB48C2, 150)
	@nativeFunction(0xC287AD90, 371)
	@nativeFunction(0xD857CF93, 380)
	@nativeFunction(0x8988AD49, 395)
	@nativeFunction(0x051C1601, 500)
	@nativeFunction(0x3A2E60BB, 620)
	@nativeFunction(0x99E4DBFA, 635)
	@nativeFunction(0x5DFF5C50, 660)
	@I32 sceMeBootStart(@I32 mode: number, @THREAD thread: Thread) {
		if (mode < 1 || mode > 4) return SceKernelErrors.ERROR_INVALID_INDEX;
		const {mediaEngine, memory} = this.context;
		const bootMode = pspModelForMemory(memory).series >= 2 && mode !== 2 ? 3 : mode;
		return thread.runKernelWork(mediaEngine.bootFirmware(bootMode), 0);
	}

	@nativeFunction(0x3D5F109C, 103)
	@nativeFunction(0xD1EA3DFD, 103)
	@nativeFunction(0xC999C966, 370)
	@nativeFunction(0x4207FF43, 370)
	@nativeFunction(0x6CE1B08B, 380)
	@nativeFunction(0xC6A460C4, 380)
	@nativeFunction(0x3C96F3AC, 395)
	@nativeFunction(0x3282188D, 395)
	@nativeFunction(0x512C1C4F, 420)
	@nativeFunction(0x1042BB35, 420)
	@nativeFunction(0xF702E73A, 500)
	@nativeFunction(0x278F2C25, 500)
	@nativeFunction(0x08921847, 570)
	@nativeFunction(0x895B7F28, 570)
	@nativeFunction(0xD0DB8EC8, 600)
	@nativeFunction(0x1CAA901D, 600)
	@nativeFunction(0xCDE4B1BD, 630)
	@nativeFunction(0xBB0481ED, 630)
	@nativeFunction(0xFA398D71, 660)
	@nativeFunction(0x635397BB, 660)
	@I32 sceMeCoreCommand(@U32 command: number, @U32 core: number, @U32 output: number,
		@U32 _unused: number, @I32 leftVolume: number, @I32 rightVolume: number, @THREAD thread: Thread) {
		switch (command) {
			case MeClockCommand.EnableAwEdramBus: return this.mePower.sceMePowerControlAwEdramBusClock(1);
			case MeClockCommand.DisableAwEdramBus: return this.mePower.sceMePowerControlAwEdramBusClock(0);
			case MeClockCommand.SetCpuGear: return this.mePower.sceMePowerSetCpuClockGear(core, output);
			case MeClockCommand.SetBusGear: return this.mePower.sceMePowerSetBusClockGear(core, output);
		}
		if (command !== 0x100 && command !== 0x101) return SceKernelErrors.ERROR_INVALID_MODE;
		const sas = this.context.moduleManager.getByName('sceSasCore').getInstance(sceSasCore)!;
		return sas.mixMediaEngineGrain(core, output, command === 0x101, leftVolume, rightVolume, thread);
	}
}

class SasCore {
	grainSamples = 0;
	outputMode = OutputMode.STEREO;
	readonly reverb = new SasReverb();
	waveformEffectIsDry = true;
	waveformEffectIsWet = false;
	wetVolumeLeft = 0;
	wetVolumeRight = 0;
	readonly voices = Array.from({length: PSP_SAS_VOICES_MAX}, (_, index) => new Voice(index));
	private mixBuffer = new Int32Array(0);

	get endFlags() { return this.voices.reduce((flags, voice) => flags | (voice.playing ? 0 : 1 << voice.index), 0); }

	get outputBytes() { return this.grainSamples * (this.outputMode === OutputMode.STEREO ? 4 : 8); }

	estimateMixDuration() {
		// Media Engine timing measured by the PSP SAS grain benchmark.
		let perSample = 0.49;
		for (const voice of this.voices) {
			if (!voice.playing || voice.paused) continue;
			if (voice.source instanceof SasNoise || voice.source instanceof SasWave) {
				perSample += 0.41;
				continue;
			}
			perSample += (voice.source instanceof PcmSoundSource ? 0.405 : 0.445) + 0.0675 * voice.pitch / PSP_SAS_PITCH_BASE;
		}
		if (this.reverb.active && this.waveformEffectIsWet) perSample += 0.64;
		return Math.floor(110 + perSample * this.grainSamples);
	}

	mix(output: Stream, withMix: boolean, leftVolume: number, rightVolume: number) {
		const grain = this.grainSamples;
		const multichannel = this.outputMode === OutputMode.MULTICHANNEL;
		const dry = multichannel || this.waveformEffectIsDry;
		const wet = multichannel || this.waveformEffectIsWet;
		if (this.mixBuffer.length < grain * 4) this.mixBuffer = new Int32Array(grain * 4);
		const buffer = this.mixBuffer;
		buffer.fill(0, 0, grain * 4);
		for (const voice of this.voices) {
			if (voice.paused || !voice.playing) continue;
			const pitch = voice.source instanceof SasNoise ? PSP_SAS_PITCH_BASE : voice.pitch;
			const {leftVolume: left, rightVolume: right, effectLeftVolume, effectRightVolume} = voice;
			for (let i = 0; i < grain && voice.playing; i++) {
				const sample = voice.renderSample(pitch);
				if (dry) {
					buffer[i] += (sample * left) >> 12;
					buffer[i + grain] += (sample * right) >> 12;
				}
				if (wet) {
					buffer[i + grain * 2] += (sample * effectLeftVolume) >> 12;
					buffer[i + grain * 3] += (sample * effectRightVolume) >> 12;
				}
			}
		}
		if (multichannel) {
			for (let i = 0; i < grain * 4; i++) output.writeInt16(MathUtils.clamp(buffer[i], -32768, 32767));
			return;
		}
		if (wet) {
			this.reverb.process(buffer.subarray(grain * 2, grain * 3), buffer.subarray(grain * 3, grain * 4), this.wetVolumeLeft, this.wetVolumeRight);
		}
		const input = withMix ? output.clone() : undefined;
		for (let i = 0; i < grain; i++) {
			let left = dry ? buffer[i] : 0;
			let right = dry ? buffer[i + grain] : 0;
			if (wet) {
				left += buffer[i + grain * 2];
				right += buffer[i + grain * 3];
			}
			if (input) {
				left += Math.floor(input.readInt16() * leftVolume / PSP_SAS_VOL_MAX);
				right += Math.floor(input.readInt16() * rightVolume / PSP_SAS_VOL_MAX);
			}
			output.writeInt16(MathUtils.clamp(left, -32768, 32767));
			output.writeInt16(MathUtils.clamp(right, -32768, 32767));
		}
	}
}

export interface SoundSource {
	hasMore: boolean;
	reset(): void;
	getNextSample(): Sample;
}


class Voice {
	envelope = new Envelope();
	on = false;
	playing = false;
	paused = false;
	leftVolume = PSP_SAS_VOL_MAX;
	rightVolume = PSP_SAS_VOL_MAX;
	effectLeftVolume = PSP_SAS_VOL_MAX;
	effectRightVolume = PSP_SAS_VOL_MAX;
	pitch = PSP_SAS_PITCH_BASE;
	source: SoundSource | SasWave | null = null;
	private keyOnDelay = 0;
	private sampleFraction = 0;
	private currentSample?: number;
	private nextSample?: number;
	private sourceReady = false;

	constructor(public index: number) {
	}

	keyOn() {
		this.on = this.playing = true;
		this.envelope.keyOn();
		this.keyOnDelay = this.source instanceof VagSoundSource ? 33 : 32;
		this.resetSource();
	}

	keyOff() {
		this.on = false;
		this.keyOnDelay = 0;
		this.envelope.keyOff();
	}

	setSource(source: SoundSource | SasWave | null) {
		this.source = source;
		this.resetSource();
	}

	private resetSource() {
		this.source?.reset();
		this.sourceReady = false;
		this.currentSample = this.nextSample = undefined;
		this.sampleFraction = 0;
	}

	private readSample(source: SoundSource | null) {
		if (source?.hasMore) return source.getNextSample().left;
	}

	private resample(source: SoundSource | null, pitch: number) {
		if (!this.sourceReady) {
			this.currentSample = this.readSample(source);
			this.nextSample = this.readSample(source);
			this.sourceReady = true;
		}
		const value = this.currentSample ?? 0;
		const next = this.nextSample ?? 0;
		const sample = value - (((value - next) * this.sampleFraction) >> 12);
		this.sampleFraction += pitch;
		while (this.sampleFraction >= PSP_SAS_PITCH_BASE) {
			this.sampleFraction -= PSP_SAS_PITCH_BASE;
			this.currentSample = this.nextSample;
			this.nextSample = this.readSample(source);
		}
		return sample;
	}

	renderSample(pitch: number) {
		const source = this.source;
		if (this.keyOnDelay > 0) {
			this.keyOnDelay--;
			// The VAG path adds one silent sample while the envelope already advances.
			if (this.keyOnDelay === 0 && source instanceof VagSoundSource) this.envelope.step();
			return 0;
		}
		const height = (Math.max(0, this.envelope.height) + 0x4000) >> 15;
		this.envelope.step();
		// Oscillator pitch is in Hz. Sampled voices still use the fixed-point resampler.
		let sample: number, sourceEnded = false;
		if (source instanceof SasWave) {
			sample = source.next(pitch);
		} else {
			sample = this.resample(source, pitch);
			sourceEnded = source !== null && this.currentSample === undefined;
		}
		if (this.envelope.ended || sourceEnded) {
			this.playing = this.on = false;
			this.envelope.end();
		}
		return (sample * height + 0x4000) >> 15;
	}
}

const enum WaveShape { Pulse, Triangle }

class SasWave {
	private phase = 0;

	constructor(readonly shape: WaveShape, public duty: number) { }

	reset() { this.phase = 0; }

	next(frequency: number) {
		const phase = this.phase;
		this.phase = (phase + frequency) % PSP_SAS_SAMPLE_RATE;
		const peak = PSP_SAS_SAMPLE_RATE * this.duty / 100;
		if (this.shape === WaveShape.Pulse) return phase < peak ? 32767 : -32768;
		// The SDK does not fully specify the triangle argument. Use it as the peak position.
		const level = phase < peak ? phase / peak : (PSP_SAS_SAMPLE_RATE - phase) / (PSP_SAS_SAMPLE_RATE - peak);
		return Math.round(level * 65535 - 32768);
	}
}

class PcmSoundSource implements SoundSource {
	private sample = new Sample(0, 0);
	constructor(private stream: Stream, private loopPosition: number) { }

	reset() {
		this.stream.position = 0;
	}

	get hasMore() {
		return this.stream.available >= 2;
	}

	getNextSample(): Sample {
		const value = this.stream.readInt16();
		if (!this.hasMore && this.loopPosition >= 0) this.stream.position = this.loopPosition * 2;
		return this.sample.set(value, value);
	}
}

class Envelope {
	readonly rates = [0, 0, 0, 0];
	readonly curves = [AdsrCurveMode.LINEAR_INCREASE, AdsrCurveMode.LINEAR_DECREASE,
		AdsrCurveMode.LINEAR_INCREASE, AdsrCurveMode.LINEAR_DECREASE];
	sustainLevel = 0;
	height = 0;
	private phase = EnvelopePhase.Off;
	private readonly product = new Int32Array(2);

	get ended() { return this.phase === EnvelopePhase.Off; }

	keyOn() { this.height = 0; this.phase = EnvelopePhase.Attack; }
	keyOff() { this.phase = EnvelopePhase.Release; }
	end() { this.height = 0; this.phase = EnvelopePhase.Off; }

	step() {
		if (this.ended) return;
		this.height = this.nextHeight(this.curves[this.phase], this.rates[this.phase]);
		switch (this.phase) {
			case EnvelopePhase.Attack:
				if (this.height >= PSP_SAS_ENVELOPE_HEIGHT_MAX) this.phase = EnvelopePhase.Decay;
				break;
			case EnvelopePhase.Decay:
				if (this.height < this.sustainLevel) this.phase = EnvelopePhase.Sustain;
				break;
			case EnvelopePhase.Sustain:
				if (this.height <= 0) this.phase = EnvelopePhase.Release;
				break;
			case EnvelopePhase.Release:
				if (this.height <= 0) this.end();
				break;
		}
		this.height = MathUtils.clamp(this.height, 0, PSP_SAS_ENVELOPE_HEIGHT_MAX);
	}

	private nextHeight(curve: AdsrCurveMode, rate: number) {
		const height = this.height;
		switch (curve) {
			case AdsrCurveMode.LINEAR_INCREASE: return height + rate;
			case AdsrCurveMode.LINEAR_DECREASE: return height - rate;
			case AdsrCurveMode.LINEAR_BENT:
				return height + (height <= PSP_SAS_ENVELOPE_HEIGHT_MAX * 3 / 4 ? rate : rate >>> 2);
			case AdsrCurveMode.EXPONENT_REV:
			case AdsrCurveMode.EXPONENT: {
				const distance = PSP_SAS_ENVELOPE_HEIGHT_MAX - height;
				const increment = Math.umul32_64(distance, rate, this.product)[1];
				return height + increment + (curve === AdsrCurveMode.EXPONENT_REV ? -Math.ceil(rate / 4) : 0x4000);
			}
			case AdsrCurveMode.DIRECT: return rate;
		}
	}

	configureSimple(first: number, second: number) {
		const attack = (first >>> 8) & 0x7f;
		const decay = (first >>> 4) & 0xf;
		const sustain = (second >>> 6) & 0x7f;
		const release = second & 0x1f;
		const sustainCurve = (second >>> 14) & 3;
		const releaseCurve = (second & 0x20) ? AdsrCurveMode.EXPONENT_REV : AdsrCurveMode.LINEAR_DECREASE;
		this.curves[EnvelopePhase.Attack] = (first & 0x8000) ? AdsrCurveMode.LINEAR_BENT : AdsrCurveMode.LINEAR_INCREASE;
		this.curves[EnvelopePhase.Decay] = AdsrCurveMode.EXPONENT_REV;
		this.curves[EnvelopePhase.Sustain] = sustainCurve;
		this.curves[EnvelopePhase.Release] = releaseCurve;
		this.rates[EnvelopePhase.Attack] = this.simpleRate(attack, 26);
		this.rates[EnvelopePhase.Decay] = decay === 0 ? 0x7fffffff : (0x80000000 >>> decay);
		this.rates[EnvelopePhase.Sustain] = this.simpleRate(sustain, sustainCurve === AdsrCurveMode.EXPONENT_REV ? 24 : 26);
		this.rates[EnvelopePhase.Release] = this.simpleReleaseRate(release, releaseCurve);
		this.sustainLevel = ((first & 0xf) + 1) << 26;
	}

	private simpleRate(value: number, shift: number) {
		return value === 0x7f ? 0 : Math.max(1, ((7 - (value & 3)) << shift) >>> (value >>> 2));
	}

	private simpleReleaseRate(value: number, curve: AdsrCurveMode) {
		if (value === 31) return 0;
		if (curve === AdsrCurveMode.EXPONENT_REV) return value === 0 ? 0x7fffffff : (0x80000000 >>> value);
		if (value === 30) return PSP_SAS_ENVELOPE_HEIGHT_MAX;
		return Math.max(1, 0x10000000 >>> value);
	}
}

enum OutputMode { STEREO = 0, MULTICHANNEL = 1 }
enum WaveformEffectType { OFF = -1, ROOM = 0, UNK1 = 1, UNK2 = 2, UNK3 = 3, HALL = 4, SPACE = 5, ECHO = 6, DELAY = 7, PIPE = 8 }
enum AdsrCurveMode { LINEAR_INCREASE = 0, LINEAR_DECREASE = 1, LINEAR_BENT = 2, EXPONENT_REV = 3, EXPONENT = 4, DIRECT = 5 }
enum EnvelopePhase { Attack, Decay, Sustain, Release, Off }

registerStateTypes('hle.sas', {SasCore, Voice, SasWave, PcmSoundSource, Envelope});
