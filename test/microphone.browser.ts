// Bundle with --global-name=MicrophoneTest and run checkMicrophone on a secure test origin.
import {Html5Microphone} from '../src/html5/Html5Microphone';
import type {MicrophoneInput} from '../src/core/microphone';

export async function checkMicrophone() {
    const devices = navigator.mediaDevices;
    const original = Object.getOwnPropertyDescriptor(devices, 'getUserMedia');
    const source = new AudioContext();
    const waveform = source.createOscillator();
    const destination = source.createMediaStreamDestination();
    waveform.connect(destination);
    // A connected microphone can send silent blocks before the first sound.
    waveform.start(source.currentTime + 0.4);
    const inputs: MicrophoneInput[] = [];
    const hasSignal = () => inputs.some(input => input.token === 42 && 'samples' in input &&
        input.samples.some(sample => sample !== 0));
    let request: MediaStreamConstraints | undefined;
    const microphone = new Html5Microphone(input => inputs.push(input), () => {}, () => {});

    try {
        Object.defineProperty(devices, 'getUserMedia', {configurable: true, value: async (constraints: MediaStreamConstraints) => {
            request = constraints;
            return destination.stream;
        }});
        microphone.configure(42);
        if (request) throw new Error('Offering a microphone must wait for a user gesture');
        await source.resume();
        await microphone.toggle();
        if (inputs.length) throw new Error('The guest must wait for the first captured audio block');
        const {audio, video} = (request as MediaStreamConstraints | undefined) ?? {};
        if (!audio || typeof audio !== 'object' || video !== false || audio.channelCount !== 1 ||
            audio.autoGainControl !== false || audio.noiseSuppression !== false || audio.echoCancellation !== false) {
            throw new Error('Expected mono capture with browser audio processing disabled');
        }
        for (let attempt = 0; attempt < 100 && !hasSignal(); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (!hasSignal()) {
            throw new Error('Expected samples from the synthetic microphone');
        }
        const first = inputs[0];
        if (!first || !('samples' in first) || !('connect' in first) || first.connect !== true || !first.samples.length) {
            throw new Error('The first microphone packet must connect the guest with PCM ready');
        }
        microphone.configure();
        const last = inputs[inputs.length - 1];
        if (microphone.active || !last || !('connected' in last) || last.connected || destination.stream.active) {
            throw new Error('Closing the microphone must stop the track and disconnect the port');
        }
    } finally {
        microphone.stop();
        waveform.stop();
        for (const track of destination.stream.getTracks()) track.stop();
        await source.close();
        if (original) Object.defineProperty(devices, 'getUserMedia', original);
        else Reflect.deleteProperty(devices, 'getUserMedia');
    }
}
