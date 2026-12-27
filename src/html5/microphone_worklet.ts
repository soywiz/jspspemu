declare const AudioWorkletProcessor: new () => {port: MessagePort};
declare function registerProcessor(name: string, processor: new () => {process(inputs: Float32Array[][]): boolean}): void;

class MicrophoneCapture extends AudioWorkletProcessor {
    private chunk = new Float32Array(1024);
    private size = 0;

    process(inputs: Float32Array[][]) {
        const mono = inputs[0]?.[0];
        if (!mono) return true;
        // Leave the node's output silent while forwarding the input to the emulator.
        for (let offset = 0; offset < mono.length;) {
            const count = Math.min(mono.length - offset, this.chunk.length - this.size);
            this.chunk.set(mono.subarray(offset, offset + count), this.size);
            this.size += count;
            offset += count;
            if (this.size === this.chunk.length) {
                this.port.postMessage(this.chunk, [this.chunk.buffer]);
                this.chunk = new Float32Array(1024);
                this.size = 0;
            }
        }
        return true;
    }
}

registerProcessor('psp-microphone', MicrophoneCapture);
