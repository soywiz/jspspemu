// Bundle with esbuild --platform=browser and run in a dedicated worker.
import '../src/emu/global';
import {FileManager} from '../src/hle/manager/file';
import {writeScreenshot} from '../src/hle/module/utilityScreenshot';
import {StorageVfs} from '../src/hle/vfs/vfs_storage';

async function checkJpeg() {
    const files = new FileManager();
    const card = new StorageVfs('screenshot-test-' + crypto.randomUUID(), ['PSP']);
    files.mount('ms0', card);
    const width = 32, height = 16;
    const pixels = new Uint8Array(width * height * 4);
    for (let offset = 0; offset < pixels.length; offset += 4) pixels.set([240, 32, 16, 255], offset);
    const result = await writeScreenshot(files, {
        imageFormat: 2, quality: 90, directory: 'TEST00001', name: 'capture', autonumber: false,
        width, height, pixels,
    });
    if (result !== 0) throw new Error('PSP screenshot returned ' + result.toString(16));
    const bytes = await card.readAllAsync('PSP/SCREENSHOT/TEST00001/capture.jpeg');
    if (new DataView(bytes).getUint16(0) !== 0xffd8) throw new Error('Expected a JPEG file');
    const image = await createImageBitmap(new Blob([bytes], {type: 'image/jpeg'}));
    try {
        if (image.width !== width || image.height !== height) throw new Error('Unexpected image dimensions');
        const context = new OffscreenCanvas(width, height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
        if (red < 200 || green > 70 || blue > 70) throw new Error('The saved frame should be red');
    } finally { image.close(); }
}

globalThis.addEventListener('message', () => {
    void checkJpeg().then(() => globalThis.postMessage({passed: true}),
        error => globalThis.postMessage({passed: false, error: String(error)}));
});
