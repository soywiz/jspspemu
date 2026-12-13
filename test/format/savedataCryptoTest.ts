import {decryptSavedata} from "../../src/core/kirk/savedata_crypto";
import {assert, describe, it} from "../@microtest";

function fromHex(hex: string) {
    return Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16));
}

describe('savedata crypto', () => {
    // Vectors from PPSSPP's sceChnnlsv, using a fixed IV and a partial final AES block.
    const vectors = [
        [1, '7e89dc570947b9e99226a1b79087bdd08b8034', 'f8f3f4f685cb4967e39fbba5e3d41771'],
        [3, 'a31f23460e3ccd0c869e7639018773fd13a1e4', 'fcc6ef944ac805244d63206f4a7b65e5'],
        [5, '9c7941c67fc72af36efbcbdad225c4d59646fc', '4a39ec6d92f6e7c7154f176a01ac9c32'],
    ] as const;

    for (const [mode, payload, hash] of vectors) {
        it(`authenticates and decrypts PSP savedata format ${mode}`, () => {
            const data = fromHex('101112131415161718191a1b1c1d1e1f' + payload);
            const tag = fromHex(hash);
            const key = mode === 1 ? undefined : Uint8Array.from({length: 16}, (_, index) => index);
            assert.equal(new TextDecoder().decode(decryptSavedata(data, mode, tag, key)), 'PSP savedata bytes!');
            data[data.length - 1] ^= 0x80;
            assert.equal(decryptSavedata(data, mode, tag, key), undefined);
        });
    }
});
