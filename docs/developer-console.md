# Browser developer console

Run these commands in the page console. Safari Web Inspector can use the same commands when attached to a tab on an iPhone or iPad.

| Command | Result |
| --- | --- |
| `jspspemu.status()` | Build, game, CPU backend, worker mode, graphics settings and frame counters. |
| `await jspspemu.games()` | Filenames in the origin's installed game library. |
| `await jspspemu.open(name)` | Launch an installed game. The filename comes from `games()`. |
| `await jspspemu.openUrl(url)` | Launch a game from an HTTP or HTTPS URL with the normal streaming reader. |
| `jspspemu.reload()` | Reload the page. Capture a snapshot first if you need to keep the current position. |
| `jspspemu.pause()` / `jspspemu.resume()` | Open the player menu to pause, or return to the game. |
| `await jspspemu.press('cross', 120)` | Hold a PSP button for the requested milliseconds. An array holds multiple buttons together. |
| `jspspemu.fastForward(true)` | Toggle fast-forward. Pass `false` to return to normal speed. |
| `jspspemu.graphics({scale: 2, upscaler: 'off', fxaa: false})` | Apply an explicit graphics configuration. `scale: 'auto'` enables adaptive quality. |
| `await jspspemu.cpu('wasm')` | Change CPU backend. An active game resumes from a memory snapshot. |
| `jspspemu.logs('off')` | Set the player and CPU worker log level. Other levels are `debug`, `log`, `info`, `warn` and `error`. |
| `await jspspemu.measure(3000)` | Measure presented frames, interpolated frames, PSP vblanks and framebuffer flips over a wall-clock interval. |
| `await jspspemu.gpu()` | Snapshot the current renderer counters. |
| `await jspspemu.snapshot()` | Capture the running game into an in-memory `ArrayBuffer`. |
| `await jspspemu.restore(snapshot)` | Restore a snapshot buffer or a file into the running game. The same buffer can be reused. |
| `await jspspemu.screenshot()` | Return a PNG `Blob` containing the game canvas. |
| `await jspspemu.breakpoints([0x08804000])` | Replace the PSP instruction breakpoint list. Call without arguments to inspect it, or pass `[]` to clear it. |
| `await jspspemu.step()` | Execute one instruction after stopping at a PSP breakpoint. |

Snapshots and PNGs stay in the page unless the caller exports them. PSP breakpoints pause before the selected instruction and report the PC, delay slot, thread ID and general-purpose registers. The scheduled CPU threads use the interpreter while a breakpoint or step is armed. Synchronous host callbacks run to completion. Clear breakpoints before benchmarking CPU performance.

## Shader timing

```js
await jspspemu.startShaderProfile()
const frames = await jspspemu.measure(3000)
const shaders = await jspspemu.stopShaderProfile()
console.table(shaders.compilation)
console.table(shaders.gpuPasses)
console.table(shaders.hostOperations)
```

Use `await jspspemu.open(name, {profileShaders: true})` or the same option on `openUrl` to start recording before the guest boots. Compilation measurements cover the duration of synchronous WebGPU calls or asynchronous pipeline promises. The renderer measures GPU execution for sampled render and compute passes when the adapter supports timestamp queries. A geometry pass can contain several shaders and draws. GPU totals cover sampled passes. [WebGPU timestamp queries](https://www.w3.org/TR/webgpu/#timestamp-query)

`hostOperations` reports the elapsed time to encode and submit a new WebGPU display image and the time spent in synchronous framebuffer canvas reads. Those reads can wait for earlier GPU work. Display submissions measure the time the worker spends preparing and submitting, while the actual GPU passes appear separately in `gpuPasses`. The browser's compositor is outside the measured interval. Each entry gives a sample count, total milliseconds and maximum milliseconds.

## Streaming

The browser uses HTTP byte ranges when the server supports them. The repository helper serves selected image files on loopback with CORS, `HEAD` and `206 Partial Content`.

```sh
node utils/serve_game_stream.js data/samples/cube.iso
```

For testing on another device, use an HTTPS origin for the player and a reachable HTTPS URL for the image. Select the files you intend to serve when you start the helper.

## Controlling an iframe

The direct parent window can call the same methods with `postMessage`. Same-origin parents are enabled by default. To trust a cross-origin host, set `JSPSPEMU_EMBED_ORIGINS` to a comma-separated list of exact parent origins when building or running the development server. Each allowed parent can access the developer API, including the game library of the embedded context, snapshots and screenshots.

```html
<iframe id="psp" src="https://emulator.example/" allow="cross-origin-isolated"></iframe>
```

```js
const frame = document.querySelector('#psp')
const origin = new URL(frame.src).origin
const pending = new Map()
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return
  const {channel, type, id, ok, result, error} = event.data ?? {}
  if (channel !== 'jspspemu' || type !== 'response' || !pending.has(id)) return
  const {resolve, reject} = pending.get(id)
  pending.delete(id)
  if (ok) resolve(result)
  else reject(new Error(error))
})
function psp(method, ...args) {
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject})
    frame.contentWindow.postMessage({channel: 'jspspemu', type: 'request', id, method, args}, origin)
  })
}
frame.addEventListener('load', async () => {
  console.log(await psp('games'))
})
```

`snapshot` returns the transferred buffer and `screenshot` returns the PNG Blob. A parent can pass that buffer back as `psp('restore', snapshot)` and keeps its copy. Untrusted windows get no reply. A caller should time out requests when the iframe is unloaded, particularly after `reload`.

The iframe's database is subject to the browser's storage partitioning. The player supplies the launcher resource policy for cross-origin embedding. For shared-memory workers, serve the parent with isolation headers and delegate the `cross-origin-isolated` permission to the player. For example, a parent's `Permissions-Policy` header can include `cross-origin-isolated=(self "https://emulator.example")`. [Cross-origin isolation requirements](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated)
