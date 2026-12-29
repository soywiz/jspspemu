import {MathUtils} from '../global/math';

interface AutomaticInputLevel {
    target: number;
    maximumGain: number;
    noiseThreshold: number;
    holdSeconds: number;
    attackSeconds: number;
    decaySeconds: number;
    quietSeconds: number;
}

export interface AnalogInputLevel {
    gain: number;
    automatic?: AutomaticInputLevel;
}

function decibelsToGain(decibels: number) {
    return 10 ** (decibels / 20);
}

const minimumGain = decibelsToGain(-17.25);

export function configureAnalogInputLevel(target: number, gain: number, noiseGate: number, hold: number,
    decay: number, attack: number): AnalogInputLevel {
    gain = MathUtils.clamp(gain, -18, 30);
    if (target >= 0) {
        // The firmware writes the WM8750 PGA in 0.75 dB steps, with 23 as unity.
        const volume = MathUtils.clamp(Math.trunc((gain * 4 + 69) / 3), 0, 63);
        return {gain: decibelsToGain((volume - 23) * 0.75)};
    }

    const level = MathUtils.clamp(Math.trunc((Math.max(target, -29) * 2 + 57) / 3), 0, 15);
    const maximumGain = decibelsToGain(MathUtils.clamp(Math.trunc(gain / 6), -2, 5) * 6);
    const threshold = MathUtils.clamp(Math.trunc((Math.max(noiseGate, -76) * 2 + 153) / 3), 0, 31);
    return {
        gain: Math.min(1, maximumGain),
        automatic: {
            target: decibelsToGain(-28.5 + 1.5 * level),
            maximumGain,
            noiseThreshold: noiseGate < 0 ? decibelsToGain(-76.5 + 1.5 * threshold) : 0,
            holdSeconds: hold > 0 ? 2 ** (Math.min(hold, 15) - 1) * (128 / 48000) : 0,
            attackSeconds: 0.006 * 2 ** MathUtils.clamp(attack, 0, 10),
            decaySeconds: 0.024 * 2 ** MathUtils.clamp(decay, 0, 10),
            quietSeconds: 0,
        },
    };
}

export function adjustAnalogInputLevel(level: AnalogInputLevel, frequency: number) {
    const {automatic} = level;
    if (!automatic) return (sample: number) => sample * level.gain;
    const {target, maximumGain, noiseThreshold, holdSeconds, attackSeconds, decaySeconds} = automatic;
    // Approximate the codec's peak detector at the guest capture sample rate.
    // The datasheet measures the ramp time over 42.75 dB of PGA travel.
    const step = 1 / frequency;
    const rampDown = decibelsToGain(-42.75 * step / attackSeconds);
    const rampUp = decibelsToGain(42.75 * step / decaySeconds);
    const limiter = decibelsToGain(-42.75 * step / 0.006);
    return (sample: number) => {
        if (!Number.isFinite(sample)) return 0;
        const amplified = sample * level.gain;
        const magnitude = Math.abs(sample);
        if (magnitude < noiseThreshold) return amplified;

        const peak = Math.abs(amplified);
        if (peak > target) {
            automatic.quietSeconds = 0;
            level.gain = Math.max(minimumGain, target / magnitude, level.gain * (peak > 0.875 ? limiter : rampDown));
        } else if (automatic.quietSeconds < holdSeconds) {
            automatic.quietSeconds += step;
        } else {
            level.gain = Math.min(maximumGain, target / magnitude, level.gain * rampUp);
        }
        return amplified;
    };
}
