jspspemu
========

[![CI](https://github.com/jspspemu/jspspemu/actions/workflows/test.yml/badge.svg)](https://github.com/jspspemu/jspspemu/actions/workflows/test.yml)
<a href="https://discord.jspspemu.soywiz.com/"><img alt="Discord" src="https://img.shields.io/discord/822982598992723978?logo=discord" /></a>

A PSP emulator made using javascript (actually typescript). It works with modern browsers.

![Valhalla Knights screenshot](/data/docs/screenshot_vallhalla_knights.jpg?raw=true "Valhalla Knights screenshot")

For [experimental Internet ad hoc multiplayer](docs/internet-adhoc.md), open the static player with `?adhoc=p2p` on both devices. Public relays can see group announcements and peers may see your IP address.

### Editing:

You can use WebStorm or Visual Studio Code, that is available for Windows, Linux and Mac.
<https://code.visualstudio.com/> or <https://www.jetbrains.com/webstorm/> 
Then you have to open the root folder, it will detect `tsconfig.json` and you will be able to edit.
In order to compile as you edit, please read next section `Building from source`.

### Building from source:

Install Node.js 22 and the locked dependencies. Build and serve the player with

```bash
npm ci
npm run build
npm run serve
```

Open the local URL printed by the server. Use `PORT=8001 pnpm serve` to keep port 8001. The development server sends the cross-origin isolation headers needed for separate CPU and GE workers.

For Cloudflare Pages, use `npm run build` as the build command and `dist/` as the output directory. The included [`_headers`](dist/_headers) file enables cross-origin isolation for the CPU and GE workers.

#### Tests

Install [Deno](https://deno.com/) 2.9.9 or later for integration tests. They use WebGPU directly on an `OffscreenCanvas`. Linux systems without a hardware GPU can use Mesa's software Vulkan driver (`mesa-vulkan-drivers` on Ubuntu). Paired network tests run two isolated consoles against a local relay.

```bash
git submodule update --init --recursive
npm test
npm run integration_test -- --shard=1/6
npm run integration_test -- --psp-test=gpu/primitives/lines
```

CI runs one integration suite split across six shards on the JavaScript dynarec. Append `--interpreted` or `--wasm` to an integration command to select another CPU backend.

### Compatibility:

The browser player requires WebGPU and a secure context (HTTPS or localhost).

Use **Save state (F2)** and **Load state (F3)** for the selected slot. The browser stores up to five slots per executable and CPU backend under `PSP/SAVESTATES/<game ID>/`. The filename includes the game ID, the SHA-1 of the executable and the CPU backend. Slots 2 through 5 add a suffix such as `-slot-3`. Existing files directly under `PSP/SAVESTATES/` remain readable when the corresponding per-game slot is absent.

Games write their own progress under `PSP/SAVEDATA/`. With Dropbox connected, the player commits new saves and states to IndexedDB first and uploads them in the background. Wait for the sync confirmation before switching devices. Pending changes stay on the original device until the same account can finish the upload.

Dropbox stays signed in when you reopen the same browser profile or installed app. The player keeps the authorization in a separate IndexedDB database on the device and renews access automatically. On a shared device, choose **Settings > Dropbox > Sign out** when you finish. If you connected before the player supported automatic renewal, sign in once more after updating.

### More information:

You can view the lastest version here (updated from git every push):
* <https://jspspemu.soywiz.com/>

Open **Browse all samples** in the player to launch a sample. The web build copies the complete `data/samples` directory to `dist/samples`.

You can reference some samples like this:
* <https://jspspemu.soywiz.com/#samples/sprite.pbp>
* <https://jspspemu.soywiz.com/#samples/reflection.pbp>
* <https://jspspemu.soywiz.com/#samples/TrigWars.zip>
* <https://jspspemu.soywiz.com/#samples/Doom.zip>

It uses promises, Typed Arrays, Audio API, Canvas, WebGPU, FullScreen API, File API, Web Workers, WebSockets and the Gamepad API.
It will use FileSystem API / IndexedDB too.

At this point it can run some demos and homebrew games.

Typescript, and the integrated console and profiler from chrome allowed me to convert some of my cspspemu code pretty fast, in a crazy weekend for this first version. You can debug apps with the chrome console.

The project can be opened with Visual Studio Express but it should work with intelliJ/webstorm or any typescript IDE too.

The emulator loads ELF, PBP, ISO, CSO, CHD and ZIP files. For PSP CHDs, use a standalone CHD v5 image with 2048-byte sectors, such as the output of `chdman createdvd -hs 2048`.

It JITs the cpu (though still slow because loops, function calls, and returns are not JITted yet) (just compiles basic blocks without any kind of control flow).
As with my other psp emulator cspspemu, it has a single instruction table that allows to create the cpu dynarec, assembler and disassembler.
It JITs the instruction decoding nested switch.
It JITs the vertex decoding.

Module exported functions are like this:
```typescript
@nativeFunction(0x13F592BC, 150)
@U32 function sceAudioOutputPannedBlocking(@I32 channelId: number, @I32 leftVolume: number, @I32 rightVolume: number, @PTR buffer: Stream): any {
    const channel = this.channels[channelId];
    return channel.channel.playAsync(core.PspAudio.convertS16ToF32(buffer.readInt16Array(2 * channel.sampleCount)));
}
```
Exported functions returning promises suspend the current psp thread until the promise is resolved.

And binary structs are defined like this so it is pretty agile to work with binary stuff:
```typescript
// http://hitmen.c02.at/files/yapspd/psp_doc/chap26.html
// 26.2.2.8
export class ElfPspModuleInfo extends Struct {
    @StructUInt16 moduleAtributes: number;
    @StructUInt16 moduleVersion: number;
    @StructStringz(28) name: string;
    @StructUInt32 gp: number;
    @StructUInt32 pc: number;
    @StructUInt32 exportsStart: number;
    @StructUInt32 exportsEnd: number;
    @StructUInt32 importsStart: number;
    @StructUInt32 importsEnd: number;
}

var item:ElfPspModuleInfo = ElfPspModuleInfo.struct.reed(stream);
var item:ElfPspModuleInfo = ElfPspModuleInfo.struct.write(stream, item);
```

The performance is mainly determined by function lookup and performing arithmetic ops with Int32Array:
http://jsperf.com/loop-with-array-as-variables/3
Maybe in the future javascript implementations will be able to convert typed arrays access into local variables/registers
and store them when exiting functions, analyzing the origin ArrayBuffer of all the typed arrays used.

You can test real psp performance with your favourite browser/platform with this demo:
* <https://jspspemu.soywiz.com/#samples/compilerPerf.pbp>
