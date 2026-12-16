
import {assert, before, after, it, describe} from "../@microtest";
import {downloadFileAsync} from "../../src/global/async";
import { DummyPspDisplay } from '../../src/core/display';
import { PspElfLoader } from '../../src/hle/elf_psp';
import { EmulatorContext } from '../../src/emu/context';
import {Stream} from "../../src/global/stream";
import {getMemoryInstance} from "../../src/core/memory";
import {registerModulesAndSyscalls} from "../../src/hle/pspmodules";
import {MemoryManager} from "../../src/hle/manager/memory";
import {SyscallManager} from "../../src/core/cpu/cpu_core";
import {ModuleManager} from "../../src/hle/manager/module";
import {ElfHeader, ElfMachine, ElfProgramHeader, ElfProgramHeaderType, ElfType} from "../../src/format/elf";

export function ref() { } // Workaround to allow typescript to include this module

describe('elf', () => {
	let stream: Stream;

	before(async () => {
        const data = await downloadFileAsync('data/samples/counter.elf')
        stream = Stream.fromArrayBuffer(data)
	});

    it('load', () => {
        //const stream = Stream.fromBase64(minifireElfBase64);
        const memory = getMemoryInstance();
        const memoryManager = new MemoryManager();
        const display = new DummyPspDisplay();
        const context = new EmulatorContext();
        const syscallManager = new SyscallManager(context);
        const moduleManager = new ModuleManager(context);
        registerModulesAndSyscalls(syscallManager, moduleManager);

		context.init(null as any, display, null as any, null as any, memoryManager, null as any, null as any, memory, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any);

        const elf = new PspElfLoader(memory, memoryManager, moduleManager, syscallManager);
        elf.load(stream);
        assert.ok(true)
    });

    it('loads packed PRX relocations against another segment', () => {
        const image = Stream.fromSize(0x200);
        image.writeBytes(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1));
        image.position = 16;
        image.writeUInt16(ElfType.Prx).writeUInt16(ElfMachine.ALLEGREX).writeUInt32(1).writeUInt32(0x40)
            .writeUInt32(ElfHeader.struct.length).writeUInt32(0).writeUInt32(0)
            .writeUInt16(ElfHeader.struct.length).writeUInt16(ElfProgramHeader.struct.length).writeUInt16(3);
        image.position = ElfHeader.struct.length;
        // The flag table describes the offset encodings. The type table maps command indexes to relocations.
        const commands = Stream.fromSize(0x30);
        commands.writeBytes(Uint8Array.of(0, 0, 3, 3, 5, 0, 1, 0x11, 9, 6, 2, 4, 5, 7, 0));
        commands.writeUInt16(0x401).writeUInt16(0x1a).writeUInt16(0x22b).writeInt16(-16);
        commands.writeUInt16(0x22c).writeUInt16(0x23a).writeUInt16(0x24a);
        const headers = [
            {type: ElfProgramHeaderType.Load, offset: 0x100, psysicalAddress: 0x100, fileSize: 0x60, memorySize: 0x60},
            {type: ElfProgramHeaderType.Load, offset: 0x170, virtualAddress: 0x8000, fileSize: 4, memorySize: 4},
            {type: ElfProgramHeaderType.Reloc2, offset: 0x180, fileSize: commands.position},
        ];
        for (const program of headers) ElfProgramHeader.struct.write(image, Object.assign(new ElfProgramHeader(), program));
        image.sliceFrom(0x140).writeUInt32(16).writeUInt32(0x3c080000).writeUInt32(0x3c090000)
            .writeUInt32(0x2508fff0).writeUInt32(0x08000004);
        image.sliceFrom(0x180).writeStream(commands.sliceWithLength(0, commands.position));

        const memory = getMemoryInstance();
        const context = new EmulatorContext();
        const loader = new PspElfLoader(memory, new MemoryManager(), new ModuleManager(context), new SyscallManager(context));
        loader.load(image.sliceFrom(0));
        const address = loader.baseAddress + 0x40;
        const target = loader.baseAddress + 0x8000;
        assert.equal(memory.readUInt32(address), target + 16);
        assert.equal(memory.readUInt32(address + 4), 0x3c080000 | ((target + 0x7ff0) >>> 16));
        assert.equal(memory.readUInt32(address + 8), 0x3c090000 | ((target + 0x7ff0) >>> 16));
        assert.equal(memory.readUInt32(address + 12), 0x25080000 | ((target - 16) & 0xffff));
        assert.equal(memory.readUInt32(address + 16), 0x0c000000 | ((target >>> 2) + 4));
    });
});
