import type {MicrophoneInput} from '../core/microphone';
import {playerAssetUrl} from '../emu/player_execution';

export class Html5Microphone {
    private token?: number;
    private stream?: MediaStream;
    private context?: AudioContext;
    private node?: AudioWorkletNode;
    private attempt = 0;

    constructor(private send: (input: MicrophoneInput) => void, private changed: () => void, private failed: () => void) {
        document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); });
        window.addEventListener('pagehide', () => this.stop());
    }

    get available() { return this.token !== undefined; }
    get active() { return !!this.context; }

    configure(token?: number) {
        if (this.token === token) return;
        this.stop();
        this.token = token;
        this.changed();
    }

    async toggle() {
        if (this.active) return this.stop();
        const token = this.token;
        if (token === undefined || document.hidden) return;
        const attempt = ++this.attempt;
        try {
            if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new Error('No audio capture');
            const context = this.context = new AudioContext();
            this.changed();
            // The emulated PSP codec applies the game's own input gain and noise gate.
            const media = navigator.mediaDevices.getUserMedia({
                audio: {channelCount: 1, autoGainControl: false, noiseSuppression: false, echoCancellation: false},
                video: false,
            }).then(stream => {
                if (attempt === this.attempt) this.stream = stream;
                else for (const track of stream.getTracks()) track.stop();
                return stream;
            });
            const [stream] = await Promise.all([media, context.resume(),
                context.audioWorklet.addModule(playerAssetUrl('microphone_worklet.js').href)]);
            if (attempt !== this.attempt) return;
            const node = this.node = new AudioWorkletNode(context, 'psp-microphone', {
                channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
            });
            node.onprocessorerror = () => { this.stop(); this.failed(); };
            const track = stream.getAudioTracks()[0];
            track.onended = () => this.stop();
            if (track.readyState === 'ended') throw new Error('Microphone disconnected');
            let firstBlock = true;
            node.port.onmessage = ({data}: MessageEvent<Float32Array>) => {
                if (attempt !== this.attempt || !data.length) return;
                const connect = firstBlock ? true : undefined;
                firstBlock = false;
                this.send({token, sampleRate: context.sampleRate, samples: data, connect});
            };
            context.createMediaStreamSource(stream).connect(node).connect(context.destination);
        } catch {
            if (attempt === this.attempt) {
                this.stop();
                this.failed();
            }
        }
    }

    stop() {
        if (!this.context) return;
        ++this.attempt;
        if (this.node) {
            this.node.onprocessorerror = null;
            this.node.port.close();
            this.node.disconnect();
            this.node = undefined;
        }
        for (const track of this.stream?.getTracks() ?? []) {
            track.onended = null;
            track.stop();
        }
        this.stream = undefined;
        void this.context.close().catch(() => {});
        this.context = undefined;
        if (this.token !== undefined) this.send({token: this.token, connected: false});
        this.changed();
    }
}
