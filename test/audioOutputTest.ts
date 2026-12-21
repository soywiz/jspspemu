import {Audio2Channel} from '../src/html5/Html5Audio';
import {AudioTempo} from '../src/html5/audioTempo';
import {assert, describe, it, Object_definePropertyTemporarilly} from './@microtest';

function audioChannel() {
    const node = {addEventListener() {}, connect() {}, disconnect() {}};
    const channel = new Audio2Channel(0, {
        sampleRate: 48000, createScriptProcessor: () => node,
    } as unknown as AudioContext);
    channel.start();
    return channel;
}

function render(channel: Audio2Channel, hidden = false) {
    const output = [new Float32Array(1024), new Float32Array(1024)];
    Object_definePropertyTemporarilly(globalThis, 'document', {configurable: true, value: {hidden}}, () => {
        channel.process({outputBuffer: {getChannelData: (i: number) => output[i]}} as AudioProcessingEvent);
    });
    return output;
}

describe('Browser audio output', () => {
    it('does not stretch an on-time stream when worker deliveries alternate between short and long intervals', () => {
        let hostMs = 0;
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            const tempo = new AudioTempo();
            let guestMs = 0;
            tempo.observe(guestMs);
            // Ratatouille mixes 256-frame packets at 44.1 kHz. At full speed
            // successive samples of the clock can span 14 and 21 packets.
            const packetMs = 256000 / 44100;
            for (let i = 0; i < 80; i++) {
                hostMs += 17.5 * packetMs;
                guestMs += (i % 2 ? 21 : 14) * packetMs;
                tempo.observe(guestMs);
                assert.equal(tempo.speed, 1);
            }
            // The same first interval can also start a real slowdown.
            for (let i = 0; i < 2; i++) {
                hostMs += 17.5 * packetMs;
                guestMs += 14 * packetMs;
                tempo.observe(guestMs);
            }
            assert.ok(Math.abs(tempo.speed - 0.8) < 0.001);
            // Recover immediately, then bound the observation window even
            // if a mild sustained slowdown has lost less than one frame.
            hostMs += 110;
            tempo.observe(guestMs += 110);
            assert.equal(tempo.speed, 1);
            for (let i = 0; i < 3; i++) {
                hostMs += 110;
                tempo.observe(guestMs += 99);
            }
            assert.ok(Math.abs(tempo.speed - 0.9) < 0.001);
        });
    });

    it('sustains a slow PSP stream without changing pitch or the stereo phase', () => {
        let hostMs = 0;
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            const channel = audioChannel();
            let guest = 0, crossings = 0, previous = 0, empty = 0;
            for (let tick = 0; tick < 240; tick++) {
                hostMs = tick * 1024 / 48;
                // 140 ms of stereo PCM every 235 ms during the crypt load.
                if (tick % 11 === 0) {
                    const packet = new Int16Array(6656 * 2);
                    for (let i = 0; i < 6656; i++) {
                        packet[i * 2] = Math.round(Math.sin((guest + i) * 2 * Math.PI / 100) * 20000);
                        packet[i * 2 + 1] = -packet[i * 2];
                    }
                    void channel.playDataAsync(2, packet, 1, 1, 48000, true, guest / 48);
                    guest += 6656;
                }
                const [left, right] = render(channel);
                if (tick < 40) continue;
                if (left.slice(-32).every(x => !x)) empty++;
                for (let i = 0; i < left.length; i++) {
                    if (left[i] > 0 && previous <= 0) crossings++;
                    previous = left[i];
                }
                assert.ok(left.every((x, i) => right[i] === -x));
            }
            assert.equal(empty, 0);
            assert.ok(Math.abs(crossings - 2048) < 20, `Expected 480 Hz, got ${crossings} crossings`);
        });
    });

    it('returns to normal tempo for a real-time movie, a pause or a restored clock', () => {
        let hostMs = 0;
        Object_definePropertyTemporarilly(performance, 'now', {configurable: true, value: () => hostMs}, () => {
            const tempo = new AudioTempo();
            tempo.observe(0);
            hostMs += 200;
            tempo.observe(110);
            assert.equal(tempo.speed, 0.55);
            hostMs += 200;
            tempo.observe(310);
            assert.equal(tempo.speed, 1);
            hostMs += 200;
            tempo.observe(410);
            assert.equal(tempo.speed, 0.5);
            hostMs += 10;
            tempo.observe(25);
            assert.equal(tempo.speed, 1);
            hostMs += 200;
            tempo.observe(125);
            assert.equal(tempo.speed, 0.5);
            hostMs += 1000;
            tempo.observe(175);
            assert.equal(tempo.speed, 1);
        });
    });

    it('consumes muted output in the background without replaying it on return', () => {
        const channel = audioChannel();
        void channel.playAsync(new Float32Array(2048).fill(1), true);
        for (let i = 0; i < 3; i++) assert.ok(render(channel, true)[0].every(x => x === 0));
        void channel.playAsync(new Float32Array(2048).fill(2), true);
        assert.ok(render(channel)[0].every(x => x === 2));
    });

    it('keeps a callback of small clocked packets and drains an isolated sound', () => {
        const channel = audioChannel();
        for (let i = 1; i <= 16; i++) void channel.playAsync(new Float32Array(64 * 2).fill(i), true);
        const played = [render(channel), render(channel), render(channel)].map(([left]) => left);
        const block = played.find(left => left[0] !== 0);
        assert.ok(block?.every((x, i) => x === 1 + (i >> 6)));
        assert.equal(played.filter(left => left[0]).length, 1);
        assert.ok(render(channel)[0].every(x => x === 0));
    });

    it('keeps unclocked playback immediate and discards buffered data on stop', () => {
        const channel = audioChannel();
        void channel.playAsync(new Float32Array(2048).fill(1));
        assert.ok(render(channel)[0].every(x => x === 1));
        void channel.playAsync(new Float32Array(2048).fill(2), true);
        channel.stop();
        channel.start();
        for (let i = 0; i < 4; i++) assert.ok(render(channel)[0].every(x => x === 0));
    });

    it('plays clocked stereo continuously when a worker packet arrives one callback late', () => {
        const channel = audioChannel();
        const output: number[] = [];
        for (let tick = 0; tick < 14; tick++) {
            if ([0, 3, 4, 6, 9, 10].includes(tick)) {
                const packet = new Float32Array(2048 * 2);
                for (let i = 0; i < packet.length; i += 2) {
                    packet[i] = tick + 1;
                    packet[i + 1] = -packet[i];
                }
                void channel.playAsync(packet, true);
            }
            const [left, right] = render(channel);
            assert.ok(left.every((x, i) => right[i] === -x));
            output.push(left[0]);
        }
        assert.equal(output.slice(output.findIndex(v => v !== 0), output.lastIndexOf(11) + 1).join(','),
            '1,1,4,4,5,5,7,7,10,10,11,11');
    });

    it('rebuilds the worker reserve when a channel starts the next movie after a short gap', () => {
        const channel = audioChannel();
        const send = (value: number) => void channel.playAsync(new Float32Array(2 * 2048).fill(value), true);
        send(1);
        for (let tick = 0; tick < 9; tick++) render(channel);
        // The channel is reused after ~107 ms of silence. The second packet
        // of the new clip arrives one callback late.
        const played: number[] = [];
        for (let tick = 0; tick < 8; tick++) {
            if (tick === 0 || tick === 3 || tick === 4) send(tick + 2);
            played.push(render(channel)[0][0]);
        }
        assert.equal(played.join(), '0,0,2,2,5,5,6,6');
    });

    it('keeps resampled movie audio continuous when the second packet takes 121 ms to arrive', () => {
        const channel = audioChannel();
        const packet = new Int16Array(2048 * 2).fill(16384);
        const blocks: Float32Array[] = [];
        for (let tick = 0; tick < 13; tick++) {
            // 44.1 kHz ATRAC at 48 kHz. The first six browser callbacks
            // see just one packet. The stream then settles to its usual rate.
            if ([0, 6, 8, 10, 12].includes(tick)) void channel.playDataAsync(2, packet, 1, 1, 44100, true);
            blocks.push(render(channel)[0]);
        }
        const first = blocks.findIndex(block => block[0] !== 0);
        assert.ok(first >= 2 && first <= 4);
        assert.ok(blocks.slice(first).every(block => block.every(value => value === blocks[first][0])));
    });

    it('starts on-time long packets promptly and drains an isolated long packet', () => {
        const packet = new Float32Array(2230 * 2).fill(1);
        const channel = audioChannel();
        void channel.playAsync(packet, true);
        render(channel);
        render(channel);
        void channel.playAsync(packet, true);
        assert.equal(render(channel)[0][0], 1);

        const isolated = audioChannel();
        void isolated.playAsync(packet, true);
        let played = 0;
        for (let tick = 0; tick < 7; tick++) played += render(isolated)[0].filter(x => x === 1).length;
        assert.equal(played, 2230);
    });

    it('restarts a long stream after one empty callback between consecutive movies', () => {
        const channel = audioChannel();
        const send = () => void channel.playAsync(new Float32Array(2 * 2229).fill(1), true);
        send();
        send();
        // Two startup callbacks, four full blocks, a partial block and one empty block.
        for (let tick = 0; tick < 8; tick++) render(channel);
        const played: Float32Array[] = [];
        for (let tick = 0; tick < 6; tick++) {
            if (tick === 0 || tick === 2 || tick === 5) send();
            played.push(render(channel)[0]);
        }
        assert.ok(played.slice(0, 2).every(block => block.every(value => value === 0)));
        assert.ok(played.slice(2).every(block => block.every(value => value === 1)));
    });

    it('does not re-prime short effects after the same gap between bursts', () => {
        const channel = audioChannel();
        void channel.playAsync(new Float32Array(2 * 256).fill(1), true);
        for (let tick = 0; tick < 8; tick++) render(channel);
        void channel.playAsync(new Float32Array(2 * 256).fill(2), true);
        assert.equal(render(channel)[0][0], 2);
    });
});
