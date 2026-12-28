enum LzoError {
    InvalidStream = -1,
    InputOverrun = -4,
    OutputOverrun = -5,
    LookbehindOverrun = -6,
    InputNotConsumed = -8,
}

/** Decode the original LZO1X stream used by miniLZO. Return its error code on failure. */
export function decodeLzo1x(input: Uint8Array, capacity: number): Uint8Array | number {
    let read = 0, written = 0;
    let output = new Uint8Array(Math.min(capacity, Math.max(256, input.length * 2)));

    const readByte = () => {
        if (read >= input.length) throw LzoError.InputOverrun;
        return input[read++];
    };

    const readLength = (inline: number, maximum: number) => {
        if (inline !== 0) return inline;
        let length = maximum;
        for (let extension = readByte(); ; extension = readByte()) {
            if (extension !== 0) return length + extension;
            length += 255;
        }
    };

    const reserve = (size: number) => {
        const end = written + size;
        if (end > capacity) throw LzoError.OutputOverrun;
        if (end > output.length) {
            const grown = new Uint8Array(Math.min(capacity, Math.max(end, output.length * 2)));
            grown.set(output);
            output = grown;
        }
        return end;
    };

    const copyLiterals = (length: number) => {
        if (read + length > input.length) throw LzoError.InputOverrun;
        const end = reserve(length);
        output.set(input.subarray(read, read + length), written);
        read += length;
        written = end;
    };

    try {
        // The low opcodes depend on the preceding literal run: none, 1–3, or 4+.
        let literalState = 0;
        if (input[0] > 17) {
            const initialLiterals = readByte() - 17;
            copyLiterals(initialLiterals);
            literalState = Math.min(initialLiterals, 4);
        }

        while (true) {
            const token = readByte();
            let length: number, distance: number, tail: number;
            if (token < 16) {
                if (literalState === 0) {
                    copyLiterals(3 + readLength(token, 15));
                    literalState = 4;
                    continue;
                }
                const longDistance = literalState === 4;
                length = longDistance ? 3 : 2;
                distance = (longDistance ? 2049 : 1) + (token >>> 2) + (readByte() << 2);
                tail = token & 3;
            } else if (token >= 64) {
                length = (token >>> 5) + 1;
                distance = 1 + ((token >>> 2) & 7) + (readByte() << 3);
                tail = token & 3;
            } else {
                const far = token < 32;
                const mask = far ? 7 : 31;
                length = 2 + readLength(token & mask, mask);
                const word = readByte() | (readByte() << 8);
                tail = word & 3;
                distance = word >>> 2;
                if (far) {
                    distance += (token & 8) << 11;
                    if (distance === 0) {
                        if (length !== 3) return LzoError.InvalidStream;
                        if (read !== input.length) return LzoError.InputNotConsumed;
                        return output.subarray(0, written);
                    }
                    distance += 0x4000;
                } else {
                    distance++;
                }
            }

            if (distance > written) return LzoError.LookbehindOverrun;
            const end = reserve(length);
            // A match may read bytes that it has just produced.
            for (; written < end; written++) output[written] = output[written - distance];
            copyLiterals(tail);
            literalState = tail;
        }
    } catch (error) {
        if (typeof error === 'number') return error;
        throw error;
    }
}
