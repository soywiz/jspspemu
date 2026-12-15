import {Stream} from "../../src/global/stream";
import {Atrac3plusConstants} from "../../src/me/atrac3plus/Atrac3plusConstants";
import {Atrac3plusDecoder} from "../../src/me/atrac3plus/Atrac3plusDecoder";
import {assert, describe, it} from "../@microtest";

describe('ATRAC3plus decoding', () => {
    it('rejects a frame containing multiple channel units without writing PCM', () => {
        const decoder = new Atrac3plusDecoder();
        const input = new Uint8Array(0x5c0);
        const pcm = Stream.fromSize(Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES * 4);
        decoder.init(input.length, 2, 2, 0);

        // Zero bits encode mono channel units without a terminating unit.
        assert.equal(decoder.decode({read8: address => input[address]}, 0, input.length, pcm), Atrac3plusConstants.AT3P_ERROR);
        assert.equal(pcm.position, 0);
    });
});
