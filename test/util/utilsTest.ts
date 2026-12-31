
import {ArrayBufferUtils, String_repeat} from "../../src/global/utils";
import {Stream} from "../../src/global/stream";
import {Int16, Int32} from "../../src/global/struct";
import {compareNumbers} from "../../src/global/array";
import {assert, before, after, it, describe} from "../@microtest";

export function ref() { } // Workaround to allow typescript to include this module

// noinspection DuplicatedCode
describe('utils', () => {
    
    describe('string repeat', () => {
        it('simple', () => {
            assert.equal('', String_repeat('a', 0));
            assert.equal('a', String_repeat('a', 1));
            assert.equal('aaaa', String_repeat('a', 4));
        });
    });

    describe('string reading', () => {
        for (const length of [256, 64 * 1024]) {
            it(`string decoding ${length}`, () => {
                const array = new Uint8Array(length);
                for (let n = 0; n < array.length; n++) array[n] = n
                const str = String.fromUint8Array(array);
                assert.equal(String.fromCharCode.apply(null, array as any), str)
            })
        }
    })

    it('compares bytes across word groups, tails and unaligned views', () => {
        for (const [leftOffset, rightOffset] of [[4, 8], [1, 0], [1, 3]]) {
            for (const length of [0, 3, 31, 32, 33, 63, 64, 69]) {
                const left = new Uint8Array(new ArrayBuffer(length + leftOffset + 1), leftOffset, length);
                const right = new Uint8Array(new ArrayBuffer(length + rightOffset + 1), rightOffset, length);
                left.fill(0x5a);
                right.set(left);
                new Uint8Array(right.buffer)[rightOffset + length] = 0xa5;
                assert.equal(ArrayBufferUtils.equalBytes(left, right), true);
                assert.equal(ArrayBufferUtils.equalBytes(left, new Uint8Array(right.buffer, rightOffset)), false);
                for (let index = 0; index < length; index++) {
                    right[index] ^= 0x80;
                    assert.equal(ArrayBufferUtils.equalBytes(left, right), false, `Missed difference at byte ${index} of ${length}`);
                    right[index] = left[index];
                }
            }
        }
        const left = new Uint8Array(64);
        const right = new Uint8Array(new SharedArrayBuffer(64));
        assert.equal(ArrayBufferUtils.equalBytes(left, right), true);
        right[31] = 1;
        assert.equal(ArrayBufferUtils.equalBytes(left, right), false);
        right[27] = 1;
        assert.equal(ArrayBufferUtils.equalBytes(left, right), false);
    });

    describe('Binary layouts', () => {
        it('should read int32', () => {
            const stream = Stream.fromArray([0x01, 0x02, 0x03, 0x04]);
            assert.equal(Int32.read(stream), 0x04030201);
        });

        it('should read int16', () => {
            const stream = Stream.fromArray([0x01, 0x02, 0x03, 0x04]);
            assert.equal(Int16.read(stream), 0x0201);
            assert.equal(Int16.read(stream), 0x0403);
        });
	}); 

	describe('Binary search', () => {
		it('none', () => {
            // noinspection JSMismatchedCollectionQueryUpdate
            const test: number[] = [];
            assert.equal(-1, test.binarySearchIndex(b => compareNumbers(0, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(11, b)));
		});

		it('one', () => {
            const test = [10];
            assert.equal(0, test.binarySearchIndex(b => compareNumbers(10, b)));

			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(0, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(11, b)));
		});

		it('odd', () => {
            const test = [10, 20, 30, 50, 100];
            assert.equal(0, test.binarySearchIndex(b => compareNumbers(10, b)));
			assert.equal(1, test.binarySearchIndex(b => compareNumbers(20, b)));
			assert.equal(2, test.binarySearchIndex(b => compareNumbers(30, b)));
			assert.equal(3, test.binarySearchIndex(b => compareNumbers(50, b)));
			assert.equal(4, test.binarySearchIndex(b => compareNumbers(100, b)));

            assert.equal(-1, test.binarySearchIndex(b => compareNumbers(0, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(11, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(21, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(31, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(51, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(101, b)));
		});

		it('even', () => {
            const test = [10, 20, 30, 50, 100, 110];
            assert.equal(0, test.binarySearchIndex(b => compareNumbers(10, b)));
			assert.equal(1, test.binarySearchIndex(b => compareNumbers(20, b)));
			assert.equal(2, test.binarySearchIndex(b => compareNumbers(30, b)));
			assert.equal(3, test.binarySearchIndex(b => compareNumbers(50, b)));
			assert.equal(4, test.binarySearchIndex(b => compareNumbers(100, b)));
			assert.equal(5, test.binarySearchIndex(b => compareNumbers(110, b)));

			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(0, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(11, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(21, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(31, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(51, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(101, b)));
			assert.equal(-1, test.binarySearchIndex(b => compareNumbers(111, b)));
		});
	});
}); 
