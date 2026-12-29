import {
    GetStruct,
    Struct,
    StructStructArray, StructStructStringz, StructUInt16,
    StructUInt32, StructUInt8,
    UInt16,
    UInt32,
    UInt8
} from "../global/struct";
import {Stream} from "../global/stream";
import {CommandEnum, decryptKirkCbc, hleUtilsBufferCopyWithRange, KIRK_AES128CBC_HEADER, KirkMode} from "../core/kirk/kirk";
import {g_tagInfo, TagInfo} from "./elf_crypted_prx_keys_144";
import {g_tagInfo2} from "./elf_crypted_prx_keys_16";
import {sha1Hash} from "./manager/hash";

const sceMagic = 0x4543537e;
const pspMagic = 0x5053507e;
const elfMagic = 0x464c457f;

export function isWrappedPspExecutable(input: Stream) {
    if (input.available < 4) return false;
    const magic = input.clone().readUInt32();
    return magic === pspMagic || magic === sceMagic;
}

class Header extends Struct{
	@StructUInt32 magic: number = 0;
	@StructUInt16 modAttr: number = 0;
	@StructUInt16 compModAttr: number = 0;
	@StructUInt8 modVerLo: number = 0;
	@StructUInt8 modVerHi: number = 0;
	@StructStructStringz(28) moduleName: string = '';
	@StructUInt8 modVersion: number = 0;
	@StructUInt8 nsegments: number = 0;
	@StructUInt32 elfSize: number = 0;
	@StructUInt32 pspSize: number = 0;
	@StructUInt32 bootEntry: number = 0;
	@StructUInt32 modInfoOffset: number = 0;
	@StructUInt32 bssSize: number = 0;
	@StructStructArray(UInt16, 4) segAlign: number[] = [];
	@StructStructArray(UInt32, 4) segAddress: number[] = [];
	@StructStructArray(UInt32, 4) segSize: number[] = [];
	@StructStructArray(UInt32, 5) reserved: number[] = [];
	@StructUInt32 devkitVersion: number = 0;
	@StructUInt8 decMode: number = 0;
	@StructUInt8 pad: number = 0;
	@StructUInt16 overlapSize: number = 0;
	@StructStructArray(UInt8, 16) aesKey: number[] = [];
	@StructStructArray(UInt8, 16) cmacKey: number[] = [];
	@StructStructArray(UInt8, 16) cmacHeaderHash: number[] = [];
	@StructUInt32 compressedSize: number = 0;
	@StructUInt32 compressedOffset: number = 0;
	@StructUInt32 unk1: number = 0;
	@StructUInt32 unk2: number = 0;
	@StructStructArray(UInt8, 16) cmacDataHash: number[] = [];
	@StructUInt32 tag: number = 0;
	@StructStructArray(UInt8, 88) sigcheck: number[] = [];
	@StructStructArray(UInt8, 20) sha1Hash: number[] = [];
	@StructStructArray(UInt8, 16) keyData: number[] = [];

}

function decrypt1(pbIn: Stream, header: Header, pti: TagInfo) {
    const cbTotal = pbIn.length;
    const _pbOut = new Uint8Array(cbTotal);
    const pbOut = Stream.fromUint8Array(_pbOut);
    pbOut.slice().writeStream(pbIn);

	// build conversion into pbOut
	pbOut.slice().writeStream(pbIn);
	pbOut.slice().writeByteRepeated(0x00, 0x150);
	pbOut.slice().writeByteRepeated(0x55, 0x40);

	// step3 demangle in place
	//kirk.KIRK_AES128CBC_HEADER.struct.write();
    const h7_header = new (KIRK_AES128CBC_HEADER)();
    h7_header.mode = KirkMode.DecryptCbc;
	h7_header.unk_4 = 0;
	h7_header.unk_8 = 0;
	h7_header.keyseed = pti.code; // initial seed for PRX
	h7_header.data_size = 0x70; // size

	GetStruct(KIRK_AES128CBC_HEADER).write(pbOut.sliceFrom(0x2C), h7_header);

	// redo part of the SIG check (step2)
    const buffer1 = Stream.fromSize(0x150);
    buffer1.sliceWithLength(0x00).writeStream(pbIn.sliceWithLength(0xD0, 0x80));
	buffer1.sliceWithLength(0x80).writeStream(pbIn.sliceWithLength(0x80, 0x50));
	buffer1.sliceWithLength(0xD0).writeStream(pbIn.sliceWithLength(0x00, 0x80));

	//console.log('buffer1', buffer1.slice().readAllBytes());

	if (pti.codeExtra != 0) {
        const buffer2 = Stream.fromSize(20 + 0xA0);

        buffer2.slice()
			// KIRK_AES128CBC_HEADER
			.writeUInt32(5)
			.writeUInt32(0)
			.writeUInt32(0)
			.writeUInt32(pti.codeExtra)
			.writeUInt32(0xA0)

			.writeStream(buffer1.sliceWithLength(0x10, 0xA0))
		;

		hleUtilsBufferCopyWithRange(
			buffer2.sliceWithLength(0, 20 + 0xA0),
			buffer2.sliceWithLength(0, 20 + 0xA0),
			CommandEnum.DECRYPT_IV_0
        );

		// copy result back
		buffer1.sliceWithLength(0x10, 0xA0).writeStream(buffer2.sliceWithLength(0, 0xA0));
	}

	pbOut.sliceFrom(0x40).writeStream(buffer1.sliceWithLength(0x40, 0x40));

	for (let iXOR = 0; iXOR < 0x70; iXOR++) pbOut.set(0x40 + iXOR, ((pbOut.get(0x40 + iXOR) ^ pti.key[0x14 + iXOR]) & 0xFF));

	hleUtilsBufferCopyWithRange(
		pbOut.sliceWithLength(0x2C, 20 + 0x70),
		pbOut.sliceWithLength(0x2C, 20 + 0x70),
		CommandEnum.DECRYPT_IV_0
    );

	for (let iXOR = 0x6F; iXOR >= 0; iXOR--) pbOut.set(0x40 + iXOR, ((pbOut.get(0x2C + iXOR) ^ pti.key[0x20 + iXOR]) & 0xFF));

	pbOut.sliceFrom(0x80).writeByteRepeated(0, 0x30);
	
	pbOut.set(0xA0, 1);
	// copy unscrambled parts from header
	pbOut.sliceFrom(0xB0).writeStream(pbIn.sliceWithLength(0xB0, 0x20)); // file size + lots of zeros
	pbOut.sliceFrom(0xD0).writeStream(pbIn.sliceWithLength(0x00, 0x80)); // ~PSP header

	// step4: do the actual decryption of code block
	//  point 0x40 bytes into the buffer to key info
	hleUtilsBufferCopyWithRange(
		pbOut.sliceWithLength(0x00, cbTotal),
		pbOut.sliceWithLength(0x40, cbTotal - 0x40),
		CommandEnum.DECRYPT_PRIVATE
	);

	//File.WriteAllBytes("../../../TestInput/temp.bin", _pbOut);

    return pbOut.sliceWithLength(0, header.compressedSize);
}

function decrypt2(input: Stream, header: Header, key: Uint8Array, code: number) {
    // PRX type 2 wraps the executable in a KIRK CMD1 packet.
    const paddedSize = Math.ceil(header.compressedSize / 16) * 16;
    if (header.compressedOffset + paddedSize > input.length - 0xd0) {
        throw new Error('Invalid PSP executable payload size');
    }
    if (header.sigcheck.some(byte => byte !== 0)) throw new Error('Invalid type 2 PSP executable header');

    const seedBlocks = new Uint8Array(0x90);
    for (let block = 0; block < 9; block++) {
        const offset = block * 16;
        seedBlocks.set(key, offset);
        seedBlocks[offset] = block;
    }
    const expandedKey = decryptKirkCbc(seedBlocks, code);

    const bytes = input.readAllBytes();
    const pspHeader = bytes.subarray(0, 0x80);
    const kirkMetadata = bytes.subarray(0xb0, 0xc0);
    // The encrypted ID, digest and KIRK header are stored out of order.
    const fields = new Uint8Array(0x60);
    fields.set(bytes.subarray(0x140, 0x150));
    fields.set(bytes.subarray(0x12c, 0x140), 0x10);
    fields.set(bytes.subarray(0x80, 0xb0), 0x24);
    fields.set(bytes.subarray(0xc0, 0xcc), 0x54);
    const decoded = decryptKirkCbc(fields, code);
    const kirkHeader = new Uint8Array(0x40);
    kirkHeader.set(decoded.subarray(0x24));
    kirkHeader.set(bytes.subarray(0xcc, 0xd0), 0x3c);

    const signedHeader = Stream.fromSize(0x14c);
    signedHeader.writeBytes(bytes.subarray(0xd0, 0xd4));
    signedHeader.writeBytes(expandedKey.subarray(0, 0x10));
    signedHeader.writeByteRepeated(0, 0x58);
    signedHeader.writeBytes(decoded.subarray(0, 0x10));
    signedHeader.writeBytes(kirkHeader);
    signedHeader.writeBytes(kirkMetadata);
    signedHeader.writeBytes(pspHeader);
    const digest = Stream.fromSize(0x14);
    sha1Hash.digest(signedHeader.sliceFrom(0), signedHeader.length, digest);
    if (digest.sliceFrom(0).readAllBytes().some((byte, index) => byte !== decoded[0x10 + index])) {
        throw new Error('Invalid PSP executable header digest');
    }

    for (let i = 0; i < kirkHeader.length; i++) kirkHeader[i] ^= expandedKey[0x10 + i];
    const decryptedHeader = decryptKirkCbc(kirkHeader, code);
    for (let i = 0; i < decryptedHeader.length; i++) decryptedHeader[i] ^= expandedKey[0x50 + i];

    const packet = bytes.slice(0x40);
    packet.fill(0, 0, 0x90);
    packet.set(decryptedHeader);
    packet[0x60] = KirkMode.Cmd1;
    packet.set(kirkMetadata, 0x70);
    packet.set(pspHeader, 0x90);

    const payload = Stream.fromSize(header.compressedSize);
    hleUtilsBufferCopyWithRange(payload, Stream.fromUint8Array(packet), CommandEnum.DECRYPT_PRIVATE);
    return payload;
}

export async function decrypt(input: Stream) {
    return (await unwrapPspExecutable(input)).executable;
}

export async function unwrapPspExecutable(input: Stream) {
    input = input.slice();
    if (input.length >= 4 && input.clone().readUInt32() === sceMagic) {
        // The optional ~SCE header stores the executable offset in its second word.
        if (input.length < 8) throw new Error('Truncated SCE header');
        const offset = input.sliceFrom(4).readUInt32();
        if (offset < 8 || offset > input.length - 4) throw new Error('Invalid SCE header size');
        input = input.sliceFrom(offset);
        if (input.clone().readUInt32() === elfMagic) return {executable: input, moduleAttributes: undefined};
    }
    if (input.length < Header.struct.length) throw new Error('Truncated PSP executable header');
    const header = Header.struct.read(input.slice());
    if (header.magic !== pspMagic) throw new Error('Invalid PSP executable header');
    const legacy = g_tagInfo.find(item => item.tag === header.tag);
    const modern = g_tagInfo2.find(item => item.tag === header.tag);
    let payload: Stream;
    if (legacy) {
        payload = decrypt1(input.slice(), header, legacy);
    } else if (modern) {
        payload = decrypt2(input.slice(), header, modern.key, modern.code);
    } else {
        throw new Error(`Unsupported PSP executable tag 0x${header.tag.toString(16).padStart(8, '0')}`);
    }
    const moduleAttributes = header.modAttr;
    if (!(header.compModAttr & 1)) return {executable: payload, moduleAttributes};
    if (header.compModAttr & 0x0f00) throw new Error('Unsupported PSP executable compression');

    // Gzip PRXs store the compressed length in the KIRK header and the ELF length in the PSP header.
    const decompressed = new Blob([payload.toArrayBuffer()]).stream().pipeThrough(new DecompressionStream('gzip'));
    let remaining = header.elfSize;
    const bounded = decompressed.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            remaining -= chunk.length;
            if (remaining < 0) throw new Error('Invalid decompressed PSP executable size');
            controller.enqueue(chunk);
        },
        flush() {
            if (remaining !== 0) throw new Error('Invalid decompressed PSP executable size');
        },
    }));
    return {executable: Stream.fromArrayBuffer(await new Response(bounded).arrayBuffer()), moduleAttributes};
}
