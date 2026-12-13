import {BOOL, BYTES, I32, nativeFunction, PTR, THREAD, U32} from '../utils';
import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {Sample} from "../../core/audio";
import {VagSoundSource} from "../../format/vag";
import {AcceptCallbacks} from "../../global/utils";
import {Thread} from "../manager/thread";

const PSP_SAS_VOL_MAX = 0x1000;
const PSP_SAS_PITCH_BASE = 0x1000;
const PSP_SAS_PITCH_MAX = 0x4000;

export class sceSasCore {
	private static PSP_SAS_VOICES_MAX = 32;
	private static PSP_SAS_GRAIN_SAMPLES = 256;
	private static PSP_SAS_LOOP_MODE_OFF = 0;
	private static PSP_SAS_LOOP_MODE_ON = 1;
	private static PSP_SAS_NOISE_FREQ_MAX = 0x3F;
	private static PSP_SAS_ENVELOPE_HEIGHT_MAX = 0x40000000;
	private static PSP_SAS_ENVELOPE_FREQ_MAX = 0x7FFFFFFF;
	private static PSP_SAS_ADSR_ATTACK = 1;
	private static PSP_SAS_ADSR_DECAY = 2;
	private static PSP_SAS_ADSR_SUSTAIN = 4;
	private static PSP_SAS_ADSR_RELEASE = 8;

	private core = new SasCore();

	constructor(private context: EmulatorContext) {
	}

	@nativeFunction(0x42778A9F, 150)
    @U32 __sceSasInit(@I32 sasCorePointer: number, @I32 grainSamples: number, @I32 maxVoices: number, @I32 outputMode: number, @I32 sampleRate: number) {
		if ((sasCorePointer & 0x3f) !== 0 || !this.context.memory.isValidAddress(sasCorePointer)) return SceKernelErrors.ERROR_SAS_INVALID_ADDRESS;
		if (maxVoices < 1 || maxVoices > sceSasCore.PSP_SAS_VOICES_MAX) return SceKernelErrors.ERROR_SAS_INVALID_MAX_VOICES;
		if (!this.validGrain(grainSamples)) return SceKernelErrors.ERROR_SAS_INVALID_GRAIN;
		if (!this.validOutputMode(outputMode)) return SceKernelErrors.ERROR_SAS_INVALID_OUTPUT_MODE;
		if (sampleRate !== 44100) return SceKernelErrors.ERROR_SAS_INVALID_SAMPLE_RATE;

		this.core = new SasCore();
		this.core.grainSamples = grainSamples;
		this.core.outputMode = outputMode;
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
    @U32 __sceSasSetVoice(@I32 sasCorePointer: number, @I32 voiceId: number, @BYTES data: Stream, @I32 loop: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        if (data == null) {
			voice.unsetSource();
			return 0;
		}
		if (data.length == 0) return SceKernelErrors.ERROR_SAS_INVALID_ADPCM_SIZE;
		if (data.length < 0x10) return SceKernelErrors.ERROR_SAS_INVALID_ADPCM_SIZE;
		if (data.length % 0x10) return SceKernelErrors.ERROR_SAS_INVALID_ADPCM_SIZE;
		if (data == Stream.INVALID) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
		if (loop != 0 && loop != 1) return SceKernelErrors.ERROR_SAS_INVALID_LOOP_POS;
		if (data == null) {
			voice.unsetSource();
		} else {
			voice.setAdpcm(data, loop);
		}
		return 0;
	}

	@nativeFunction(0xE1CD9561, 150)
    @U32 __sceSasSetVoicePCM(@I32 sasCorePointer: number, @I32 voiceId: number, @BYTES data: Stream, @I32 loop: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        if (data == null) {
			voice.unsetSource();
		} else {
			voice.setPCM(data, loop);
		}
		return 0;
	}

	@nativeFunction(0x50A14DFC, 150)
    @U32 __sceSasCoreWithMix(@I32 sasCorePointer: number, @PTR sasOut: Stream, @I32 leftVolume: number, @I32 rightVolume: number, @THREAD thread: Thread) {
		return this.mixGrain(sasCorePointer, sasOut, leftVolume, rightVolume, thread);
	}

	@nativeFunction(0xA3589D81, 150)
    @U32 __sceSasCore(@I32 sasCorePointer: number, @PTR sasOut: Stream, @THREAD thread: Thread) {
		return this.mixGrain(sasCorePointer, sasOut, PSP_SAS_VOL_MAX, PSP_SAS_VOL_MAX, thread);
	}

	private mixGrain(sasCorePointer: number, output: Stream, leftVolume: number, rightVolume: number, thread: Thread) {
		if (!output || output === Stream.INVALID || output.available < this.core.outputBytes) return SceKernelErrors.ERROR_SAS_INVALID_PARAMETER;
		if (!thread.manager.dispatchEnabled || (!thread.state.IC && !thread.state.insideInterrupt)) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const microseconds = this.core.estimateMixDuration();
		const result = this.core.mix(sasCorePointer, output, leftVolume, rightVolume);
		return thread.state.insideInterrupt ? result : thread.delay(microseconds, AcceptCallbacks.NO, result);
	}

	@nativeFunction(0x68A46B95, 150)
    @U32 __sceSasGetEndFlag(@I32 sasCorePointer: number) {
		return this.core.endFlags;
	}

	@nativeFunction(0x33D4AB37, 150)
    @U32 __sceSasRevType(@I32 sasCorePointer: number, @I32 waveformEffectType: WaveformEffectType) {
		this.core.waveformEffectType = waveformEffectType;
		return 0;
	}

	@nativeFunction(0xF983B186, 150)
    @U32 __sceSasRevVON(@I32 sasCorePointer: number, @I32 waveformEffectIsDry: boolean, @I32 waveformEffectIsWet: boolean) {
		this.core.waveformEffectIsDry = waveformEffectIsDry;
		this.core.waveformEffectIsWet = waveformEffectIsWet;
		return 0;
	}

	@nativeFunction(0xD5A229C9, 150)
    @U32 __sceSasRevEVOL(@I32 sasCorePointer: number, @I32 leftVolume: number, @I32 rightVolume: number) {
		this.core.leftVolume = leftVolume;
		this.core.rightVolume = rightVolume;
		return 0;
	}

	private hasSasCoreVoice(sasCorePointer: number, voiceId: number) {
		return this.core.voices[voiceId] != null;
	}

	private getSasCoreVoice(sasCorePointer: number, voiceId: number) {
		return this.core.voices[voiceId];
	}

	@nativeFunction(0x019B25EB, 150)
    @U32 __sceSasSetADSR(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 flags: AdsrFlags, @I32 attackRate: number, @I32 decayRate: number, @I32 sustainRate: number, @I32 releaseRate: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);

        if (flags & AdsrFlags.HasAttack) voice.envelope.attackRate = attackRate;
		if (flags & AdsrFlags.HasDecay) voice.envelope.decayRate = decayRate;
		if (flags & AdsrFlags.HasSustain) voice.envelope.sustainRate = sustainRate;
		if (flags & AdsrFlags.HasRelease) voice.envelope.releaseRate = releaseRate;

		return 0;
	}

	@nativeFunction(0x9EC3676A, 150)
    @U32 __sceSasSetADSRmode(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 flags: AdsrFlags, @I32 attackCurveMode: AdsrCurveMode, @I32 decayCurveMode: AdsrCurveMode, @I32 sustainCurveMode: AdsrCurveMode, @I32 releaseCurveMode: AdsrCurveMode) {
		console.warn('__sceSasSetADSRmode not implemented!');
		return 0;
	}

	@nativeFunction(0xA0CF2FA4, 150)
    @U32 __sceSasSetKeyOff(@I32 sasCorePointer: number, @I32 voiceId: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        if (!voice.paused) return SceKernelErrors.ERROR_SAS_VOICE_PAUSED;
		voice.setOn(false);
		return 0;
	}

	@nativeFunction(0x76F01ACA, 150)
    @U32 __sceSasSetKeyOn(@I32 sasCorePointer: number, @I32 voiceId: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        voice.setOn(true);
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
        voice.sustainLevel = sustainLevel;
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
		this.core.voices.forEach((voice) => {
			heightPtr.writeInt32(voice.envelope.height);
		});
		return 0;
	}

	@nativeFunction(0xB7660A23, 150)
    @U32 __sceSasSetNoise(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 noiseFrequency: number) {
		if (noiseFrequency < 0 || noiseFrequency >= 64) return SceKernelErrors.ERROR_SAS_INVALID_NOISE_CLOCK;
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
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
		this.core.delay = delay;
		this.core.feedback = feedback;
		// Not implemented
		return 0;
	}

	@nativeFunction(0xCBCD4F79, 150)
    @U32 __sceSasSetSimpleADSR(@I32 sasCorePointer: number, @I32 voiceId: number, @I32 env1Bitfield: number, @I32 env2Bitfield: number) {
		if (!this.hasSasCoreVoice(sasCorePointer, voiceId)) return SceKernelErrors.ERROR_SAS_INVALID_VOICE;
        const voice = this.getSasCoreVoice(sasCorePointer, voiceId);
        return 0;
	}
}

class SasCore {
	grainSamples = 0;
	outputMode = OutputMode.STEREO;
	delay = 0;
	feedback = 0;
	endFlags = 0;
	waveformEffectType = WaveformEffectType.OFF;
	waveformEffectIsDry = false;
	waveformEffectIsWet = false;
	leftVolume = PSP_SAS_VOL_MAX;
	rightVolume = PSP_SAS_VOL_MAX;
	voices: Voice[] = [];
	bufferTempArray = <Sample[]>[];

	constructor() {
		while (this.voices.length < 32) this.voices.push(new Voice(this.voices.length));
	}

	private get channels() { return this.outputMode === OutputMode.STEREO ? 2 : 1; }

	get outputBytes() { return this.grainSamples * this.channels * 2; }

	estimateMixDuration() {
		// Media Engine timing measured by the PSP SAS grain benchmark.
		let perSample = 0.49;
		for (const voice of this.voices) {
			if (!voice.onAndPlaying || voice.paused) continue;
			perSample += (voice.source instanceof PcmSoundSource ? 0.405 : 0.445) + 0.0675 * voice.pitch / PSP_SAS_PITCH_BASE;
		}
		if (this.waveformEffectType >= 0 && this.waveformEffectIsWet) perSample += 0.64;
		return Math.floor(110 + perSample * this.grainSamples);
	}

	mix(sasCorePointer: number, sasOut: Stream, leftVolume: number, rightVolume: number) {
		while (this.bufferTempArray.length < this.grainSamples) this.bufferTempArray.push(new Sample(0, 0));

		const numberOfChannels = this.channels;
        const numberOfSamples = this.grainSamples;

		for (let n = 0; n < numberOfSamples; n++) this.bufferTempArray[n].set(0, 0);

		for (let n = 0; n < this.voices.length; n++) {
            const voice = this.voices[n];
            if (!voice.onAndPlaying || voice.paused || voice.pitch === 0) continue;

			//const sampleLeftSum = 0, sampleRightSum = 0;
			//const sampleLeftMax = 0, sampleRightMax = 0;
			//const sampleCount = 0;

            let pos = 0;
            let prevPosDiv = -1;
			while (true) {
				if ((voice.source != null) && (voice.source.hasMore)) {
                    const posDiv = Math.floor(pos / voice.pitch);

					if (posDiv >= numberOfSamples) break;

					const sample = voice.source.getNextSample();

					for (let m = prevPosDiv + 1; m <= posDiv; m++) {
						//sampleLeftSum += voice.leftVolume;
						//sampleRightSum += voice.rightVolume;
						//
						//sampleLeftMax = Math.max(sampleLeftMax, Math.abs(voice.leftVolume));
						//sampleRightMax = Math.max(sampleRightMax, Math.abs(voice.rightVolume));
						//
						//sampleCount++;
						this.bufferTempArray[m].addScaled(sample, voice.leftVolume / PSP_SAS_VOL_MAX, voice.rightVolume / PSP_SAS_VOL_MAX);
					}

					prevPosDiv = posDiv;
					pos += PSP_SAS_PITCH_BASE;
				} else {
					voice.setPlaying(false);
					break;
				}
			}
		}

		for (let n = 0; n < numberOfSamples; n++) {
            const sample = this.bufferTempArray[n];
            sample.scale(leftVolume / PSP_SAS_VOL_MAX, rightVolume / PSP_SAS_VOL_MAX);

			if (numberOfChannels >= 1) sasOut.writeInt16(MathUtils.clamp(sample.left, -32768, 32767));
			if (numberOfChannels >= 2) sasOut.writeInt16(MathUtils.clamp(sample.right, -32768, 32767));
		}

		return 0;
	}
}

export interface SoundSource {
	hasMore: boolean;
	reset(): void;
	getNextSample(): Sample;
}


class Voice {
	envelope = new Envelope();
	sustainLevel = 0;
	on = false;
	playing = false;
	paused = false;
	leftVolume = PSP_SAS_VOL_MAX;
	rightVolume = PSP_SAS_VOL_MAX;
	effectLeftVolume = PSP_SAS_VOL_MAX;
	effectRightVolume = PSP_SAS_VOL_MAX;
	pitch = PSP_SAS_PITCH_BASE;
	source: SoundSource | null = null;

	constructor(public index: number) {
	}

	get onAndPlaying() {
		return this.on && this.playing;
	}

	setOn(set: boolean) {
		this.on = set;
		this.setPlaying(set);
	}

	setPlaying(set: boolean) {
		this.playing = set;

		// CHECK. Reset on change?
		if (this.source) this.source.reset();
	}

	get ended() {
		return !this.playing;
	}

	unsetSource() {
		this.source = null;
	}

	setAdpcm(stream: Stream, loopCount: number) {
		this.source = new VagSoundSource(stream, loopCount);
		this.source.reset();
	}

	setPCM(stream: Stream, loopCount: number) {
		this.source = new PcmSoundSource(stream, loopCount);
		this.source.reset();
	}
}


export class PcmSoundSource implements SoundSource {
    public dummySample = new Sample(0, 0)

	constructor(stream: Stream, loopCount: number) {
	}

	reset() {
	}

	get hasMore() {
		return false;
	}

	getNextSample(): Sample {
		return this.dummySample;
	}
}

class Envelope {
	attackRate = 0;
	decayRate = 0;
	sustainRate = 0;
	releaseRate = 0;
	height = 0;
}

enum OutputMode { STEREO = 0, MULTICHANNEL = 1 }
enum WaveformEffectType { OFF = -1, ROOM = 0, UNK1 = 1, UNK2 = 2, UNK3 = 3, HALL = 4, SPACE = 5, ECHO = 6, DELAY = 7, PIPE = 8 }
enum AdsrCurveMode { LINEAR_INCREASE = 0, LINEAR_DECREASE = 1, LINEAR_BENT = 2, EXPONENT_REV = 3, EXPONENT = 4, DIRECT = 5 }

enum AdsrFlags {
	HasAttack = (1 << 0),
	HasDecay = (1 << 1),
	HasSustain = (1 << 2),
	HasRelease = (1 << 3),
}
