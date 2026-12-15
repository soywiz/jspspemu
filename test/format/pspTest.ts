import {assert, before, after, it, describe} from "../@microtest";
import {Stream} from "../../src/global/stream";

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
})
