import {CpuState} from "../core/cpu/cpu_core";
import {Memory} from "../core/memory";
import {Integer64} from "../global/int64";
import {Stream} from "../global/stream";

export function readPrintfWord(state: CpuState, index: number) {
    if (index < 8) return state.getGPR(4 + index) >>> 0;
    const address = (state.SP >>> 0) + (index - 8) * 4;
    return state.memory.isValidRange(address, 4) ? state.memory.lwu(address) : undefined;
}

function formatFloat(bits: Integer64, type: string, precision: number | undefined, alternate: boolean) {
    const data = new DataView(new ArrayBuffer(8));
    data.setUint32(0, bits.low, true);
    data.setUint32(4, bits.high, true);
    const value = data.getFloat64(0, true);
    const abs = Math.abs(value);
    const places = Math.min(precision ?? 6, 100);
    const style = type.toLowerCase();
    let text: string;
    if (Number.isNaN(abs)) text = "nan";
    else if (!Number.isFinite(abs)) text = "inf";
    else if (style === "f") text = abs.toFixed(places);
    else if (style === "e") text = abs.toExponential(places);
    else {
        const digits = Math.max(1, places);
        const exponential = abs.toExponential(digits - 1);
        const exponent = Number(exponential.split("e")[1]);
        text = exponent < -4 || exponent >= digits ? exponential : abs.toFixed(Math.min(digits - 1 - exponent, 100));
        if (!alternate) text = text.replace(/(\.\d*?[1-9])0+(?=e|$)|\.0+(?=e|$)/, "$1");
    }
    if (alternate && Number.isFinite(abs) && !text.includes(".")) {
        text = text.replace(/e|$/, match => "." + match);
    }
    text = text.replace(/e([+-])(\d)$/, (_, sign: string, digit: string) => `e${sign}0${digit}`);
    return {text: style === type ? text : text.toUpperCase(), negative: bits.high < 0};
}

export function formatPrintf(
    memory: Memory, format: string, readWord: (index: number) => number | undefined, first: number, capacity: number
) {
    let count = 0;
    let index = first;
    const result: string[] = [];
    const append = (value: string) => {
        if (count < capacity) result.push(value.slice(0, capacity - count));
        count += value.length;
    };
    const pad = (value: string, length: number) => {
        if (length <= 0) return;
        if (count < capacity) result.push(value.repeat(Math.min(length, capacity - count)));
        count += length;
    };
    const specifiers = /%%|%([-+#0 ]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|ll|[hljztL])?([diuoxXcspfeEgGF])/g;
    let offset = 0;
    let match: RegExpExecArray | null;

    while ((match = specifiers.exec(format)) !== null) {
        append(format.slice(offset, match.index));
        offset = specifiers.lastIndex;
        if (match[0] === "%%") {
            append("%");
            continue;
        }
        const [, flags, width, decimals, length, type] = match;
        const widthValue = width === "*" ? readWord(index++) : Number(width ?? 0);
        const precisionValue = decimals === "*" ? readWord(index++) : decimals === undefined ? undefined : Number(decimals);
        if (widthValue === undefined || (decimals === "*" && precisionValue === undefined)) return null;
        const fieldWidth = width === "*" ? widthValue | 0 : widthValue;
        const signedPrecision = decimals === "*" ? precisionValue! | 0 : precisionValue;
        const precision = signedPrecision !== undefined && signedPrecision >= 0 ? signedPrecision : undefined;
        if (!Number.isSafeInteger(fieldWidth) || (precision !== undefined && !Number.isSafeInteger(precision))) return null;

        const float = /[feEgGF]/.test(type);
        const wide = float || length === "ll" || length === "j";
        if (wide) index += index & 1;
        const low = readWord(index++);
        const high = wide ? readWord(index++) : 0;
        if (low === undefined || high === undefined) return null;
        let value: string;
        let prefix = "";
        let zeros = 0;
        if (type === "s") {
            const string = memory.getPointerStream(low);
            value = string && string.available ? string.readStringz(precision) : "(null)".slice(0, precision);
        } else if (type === "c") {
            value = String.fromCharCode(low & 0xFF);
        } else if (float) {
            const formatted = formatFloat(Integer64.fromBits(low, high), type, precision, flags.includes("#"));
            value = formatted.text;
            prefix = formatted.negative ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
        } else {
            const radix = type === "x" || type === "X" || type === "p" ? 16 : type === "o" ? 8 : 10;
            const signed = type === "d" || type === "i";
            const word = length === "hh" ? (signed ? (low << 24) >> 24 : low & 0xFF) :
                length === "h" ? (signed ? (low << 16) >> 16 : low & 0xFFFF) : signed ? low | 0 : low;
            const number = wide ? Integer64.fromBits(low, high) : signed ? Integer64.fromInt(word) : Integer64.fromUnsignedInt(word);
            const negative = signed && number.isNegative();
            value = precision === 0 && number.isZero() && type !== "p" ? "" :
                (negative ? number.negate() : number).toUnsignedString(radix);
            if (type === "X") value = value.toUpperCase();
            if (type === "p" || ((type === "x" || type === "X") && flags.includes("#") && !number.isZero())) {
                prefix = type === "X" ? "0X" : "0x";
            } else if (signed) {
                prefix = negative ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
            }
            zeros = Math.max(0, (precision ?? 0) - value.length);
            if (type === "o" && flags.includes("#") && zeros === 0 && !value.startsWith("0")) zeros = 1;
        }

        const spaces = Math.abs(fieldWidth) - value.length - prefix.length - zeros;
        const left = fieldWidth < 0 || flags.includes("-");
        const numeric = type !== "s" && type !== "c";
        const zeroPad = numeric && flags.includes("0") && !left && (float || precision === undefined);
        if (!left && !zeroPad) pad(" ", spaces);
        append(prefix);
        if (zeroPad) zeros += Math.max(0, spaces);
        pad("0", zeros);
        append(value);
        if (left) pad(" ", spaces);
    }
    append(format.slice(offset));
    return {text: result.join(""), count};
}

export function printfToBuffer(
    state: CpuState, destination: Stream | null, format: Stream | null, first: number, size?: number,
    readWord = (index: number) => readPrintfWord(state, index)
) {
    if (!format || !format.available || (size !== 0 && (!destination || !destination.available))) return -1;
    const capacity = Math.max(0, Math.min(destination?.available ?? 0, size ?? Infinity) - 1);
    const result = formatPrintf(state.memory, format.readStringz(), readWord, first, capacity);
    if (!result || result.count > 0x7FFFFFFF) return -1;
    if (destination && destination.available && size !== 0) destination.writeStringz(result.text);
    return result.count;
}
