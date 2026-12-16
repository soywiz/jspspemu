import {assert, before, after, it, describe} from "../@microtest";
import {MemoryAsyncStream, Stream} from "../../src/global/stream";
import {detectFormatAsync} from "../../src/format/format";

export function ref() { } // Workaround to allow typescript to include this module

import {downloadFileAsync} from "../../src/global/async";
import {decrypt} from "../../src/hle/elf_crypted_prx";

describe('psp', () => {
    let testInputStream: Stream;
    let testExpectedStream: Stream;

    before(async () => {
        testInputStream = Stream.fromArrayBuffer(await downloadFileAsync('data/samples/TEST_EBOOT.BIN'))
        testExpectedStream = Stream.fromArrayBuffer(await downloadFileAsync('data/samples/TEST_BOOT.BIN'))
	})

	it('should load fine', async () => {
        const resultByteArray = (await decrypt(testInputStream)).slice().readAllBytes();
        const expectedByteArray = testExpectedStream.slice().readAllBytes();
        assert.equal(resultByteArray.length, expectedByteArray.length);
		for (let n = 0; n < resultByteArray.length; n++) {
			if (resultByteArray[n] != expectedByteArray[n]) {
				assert.equal(resultByteArray[n], expectedByteArray[n], `failed at ${n} with total length ${resultByteArray.length}`);
			}
		}
	})

    it('decrypts and expands a gzip PRX with tag zero', async () => {
        // A synthetic 1.x PRX containing a small gzip payload.
        const prx = Stream.fromBase64(`
            flBTUAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGgAAACQAQAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAxAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA55W9gQL8EkV3Qh2O0
            trZxXQYJQx4KuGxIe12AqYCnpzHCcHAeLgDbp2V4A7BOH6T6t+XHnXrqObS1N6vXszySLTbnvE+Y
            TCE1mUC3AZ/YMqlzAC7hHc7PGLWwqmmQbdaRZM1MtNJ/L0xZ7xchL7EPQKT9nmzHN59u/+hsBhLj
            uw==
        `);
        const executable = await decrypt(prx);
        assert.equal(executable.toStringAll(), 'Synthetic PSP PRX payload\n'.repeat(4));
    });

    it('decrypts an SCE-wrapped gzip PRX with an extra KIRK pass', async () => {
        // A synthetic 2.0 PRX with tag 0x4467415d and a 64-byte SCE header.
        const prx = Stream.fromBase64(`
            flNDRUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAH5QU1AAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABoAAAAkAEAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAA70R+AkdPcQBu9Zh14tR2wztLhiLWah55kuA4eVxD4+xmSebc
            JUSBw1Zixy2U0jCUMQAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABdQWdEAAAAAAAAAAAA
            AAAAHScuPfcm0pAq/9fcwIJhPl+G4qx1sjSOXCk0i4OThU0TwFfjh+YII441XEv239hPYFsJdiTJ
            eqETINf0DCV0EacAu8Pz3V/RZ10kpTM3x2b/jimA8sKbMxP0swh9Dw5V139ySW2QHkJYbfbFeq2w
            fS0257xPmEwhNZlAtwGf2DKpcwAu4R3Ozxi1sKppkG3WkWTNTLTSfy9MWe8XIS+xD0Ck/Z5sxzef
            bv/obAYS47s=
        `);
        assert.equal(await detectFormatAsync(MemoryAsyncStream.fromArrayBuffer(prx.toArrayBuffer())), 'psp');
        assert.equal((await decrypt(prx)).toStringAll(), 'Synthetic PSP PRX payload\n'.repeat(4));
    });

    it('decrypts a type 2 PRX and verifies its header digest', async () => {
        const prx = Stream.fromBase64(`
            flBTUAAAAAAAAHN5bnRoZXRpYwAAAAAAAAAAAAAAAAAAAAAAAAAAACEAAACAAQAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAkAAAB0eVQJREOrc9UMWMxIEAG2MVxczuhtXtF/OUEB5FMf4cMFwxm/BEnXG+C4
            IVHGVbshAAAAgAAAAAAAAAAAAAAAGuqZyHjPTsQ9qnxKmaaYNfATFtkAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAtErO0RCVdOppwJdALVJztaO1PCI4d/UXTW74J1yJfUdIfBg2VZNq/UY+
            W0LXsTNHOEo2sq7cGIE7y9R79h1SD7pnl1LUi19W2fco1kx9M3W4NHM0
        `);
        assert.equal((await decrypt(prx)).toStringAll(), 'Synthetic type 2 PSP PRX payload\n');

        prx.set(0x12c, prx.get(0x12c) ^ 1);
        const error = await assert.catchExceptionAsync(() => decrypt(prx));
        assert.equal(error.message, 'Invalid PSP executable header digest');
    });
})
