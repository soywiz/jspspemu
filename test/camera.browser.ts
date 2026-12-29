// Bundle with --global-name=CameraTest and run checkCamera on a secure test origin.
import {Html5Camera} from '../src/html5/Html5Camera';
import type {CameraInput} from '../src/core/camera';

function check(value: unknown, message: string) {
    if (!value) throw new Error(message);
}

export async function checkCamera() {
    const devices = navigator.mediaDevices;
    const original = Object.getOwnPropertyDescriptor(devices, 'getUserMedia');
    const source = document.createElement('canvas');
    source.width = 640;
    source.height = 480;
    const ctx = source.getContext('2d')!;
    const paint = () => {
        ctx.fillStyle = '#cc3311';
        ctx.fillRect(0, 0, 640, 480);
        ctx.fillStyle = '#00aa88';
        ctx.fillRect(120, 120, 100, 100);
        ctx.fillStyle = '#787878';
        ctx.fillRect(280, 235, 40, 20);
        ctx.fillStyle = '#909090';
        ctx.fillRect(320, 235, 40, 20);
    };
    let failed = 0, calls = 0;
    const frames: CameraInput[] = [];
    const streams: MediaStream[] = [];
    const exposureChanges: MediaTrackConstraints[] = [];
    let rejectExposure = false;
    let rejectWhiteBalance = false;
    let pauseExposure = false;
    let resumeExposure: (() => void) | undefined;
    const camera = new Html5Camera(input => frames.push(input), () => {}, () => failed++);
    const format = {width: 480, height: 272, fps: 30, maxBytes: 32768};
    const timer = window.setInterval(paint, 31);
    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    try {
        Object.defineProperty(devices, 'getUserMedia', {configurable: true, value: async (constraints: MediaStreamConstraints) => {
            calls++;
            check(!!constraints.video && constraints.audio === false, 'Only video should be requested');
            if (calls === 1) throw new DOMException('Denied', 'NotAllowedError');
            const stream = source.captureStream(30);
            const track = stream.getVideoTracks()[0];
            track.getCapabilities = () => ({
                frameRate: {min: 1, max: 30}, exposureMode: ['continuous', 'manual'],
                exposureTime: {min: 1, max: 1000, step: 1},
                whiteBalanceMode: ['continuous', 'manual'], colorTemperature: {min: 3000, max: 6500, step: 100},
            });
            track.getSettings = () => ({frameRate: 30, exposureMode: 'continuous', exposureTime: 104, whiteBalanceMode: 'continuous'});
            track.getConstraints = () => ({width: {ideal: 640}});
            track.applyConstraints = async constraints => {
                exposureChanges.push(constraints!);
                if (pauseExposure) await new Promise<void>(resolve => { resumeExposure = resolve; });
                if (rejectExposure) throw new DOMException('Unsupported', 'OverconstrainedError');
                const temperature = (constraints as MediaTrackConstraints & {colorTemperature?: {exact: number}}).colorTemperature;
                if (rejectWhiteBalance && temperature?.exact === 3000) throw new DOMException('Unsupported', 'OverconstrainedError');
            };
            streams.push(stream);
            return stream;
        }});
        camera.configure({token: 1});
        check(calls === 0, 'Offering a camera cannot start capture');
        await camera.toggle();
        check(failed === 1 && !camera.active, 'Permission denial must allow a retry');

        const opening = camera.toggle();
        camera.stop();
        await opening;
        check(!streams[0].active, 'Cancel must stop a late permission grant');
        camera.configure({token: 2, format});
        await camera.toggle();
        for (let i = 0; i < 50 && !frames.some(frame => frame.jpeg); i++) await delay(40);
        const first = frames.find(frame => frame.jpeg);
        check(first?.token === 2 && first.jpeg && first.jpeg.length <= format.maxBytes, 'JPEG budget and request token');
        const bitmap = await createImageBitmap(new Blob([first!.jpeg! as Uint8Array<ArrayBuffer>]));
        check(bitmap.width === format.width && bitmap.height === format.height, 'Requested PSP dimensions');
        bitmap.close();

        camera.configure({token: 3, format: {...format, flip: true, mirror: true, quality: .5}});
        for (let i = 0; i < 50 && !frames.some(frame => frame.token === 3 && frame.jpeg); i++) await delay(40);
        const still = frames.find(frame => frame.token === 3 && frame.jpeg);
        check(still?.jpeg && still.jpeg.length <= format.maxBytes, 'Still JPEG budget and request token');
        const image = await createImageBitmap(new Blob([still!.jpeg! as Uint8Array<ArrayBuffer>]));
        const output = document.createElement('canvas');
        output.width = format.width;
        output.height = format.height;
        const decoded = output.getContext('2d')!;
        decoded.drawImage(image, 0, 0);
        image.close();
        const [red, green] = decoded.getImageData(359, 195, 1, 1).data;
        const [leftRed, leftGreen] = decoded.getImageData(120, 76, 1, 1).data;
        check(green > red + 60 && leftRed > leftGreen + 60, 'Still frames must apply mirror and flip before JPEG encoding');

        camera.configure({token: 4, format: {...format, zoom: 2}});
        for (let i = 0; i < 50 && !frames.some(frame => frame.token === 4 && frame.jpeg); i++) await delay(40);
        const zoomed = frames.find(frame => frame.token === 4 && frame.jpeg);
        check(zoomed?.jpeg, 'A zoomed video frame must be available');
        const zoomedBitmap = await createImageBitmap(new Blob([zoomed!.jpeg! as Uint8Array<ArrayBuffer>]));
        decoded.drawImage(zoomedBitmap, 0, 0);
        zoomedBitmap.close();
        const [zoomedRed, zoomedGreen] = decoded.getImageData(40, 50, 1, 1).data;
        check(zoomedGreen > zoomedRed + 60, 'A 2× zoom must enlarge the center crop before JPEG encoding');

        const defaults = {brightness: 128, contrast: 64, saturation: 125, effectMode: 0, evLevel: 8};
        const imageCases = [
            {image: {brightness: 160}, passes: (_r: number, g: number) => g > 72, label: 'Brightness'},
            {image: {contrast: 0}, passes: (r: number, g: number, b: number) => Math.abs(r - 128) < 8 && Math.abs(g - b) < 8, label: 'Contrast'},
            {image: {saturation: 0}, passes: (r: number, g: number, b: number) => r < 115 && Math.abs(r - g) < 8 && Math.abs(g - b) < 8, label: 'Saturation'},
            {image: {evLevel: 12}, passes: (r: number) => r > 80 && r < 125, label: 'Exposure'},
            {image: {effectMode: 1}, passes: (r: number, g: number, b: number) => r < 75 && g > 180 && b > 210, label: 'Negative effect'},
            {image: {effectMode: 4}, passes: (r: number, g: number, b: number) => b > r + 45 && b > g + 35, label: 'Blue effect'},
        ];
        for (const [index, {image: settings, passes, label}] of imageCases.entries()) {
            const token = 5 + index;
            camera.configure({token, format: {...format, image: {...defaults, ...settings}}});
            for (let i = 0; i < 50 && !frames.some(frame => frame.token === token && frame.jpeg); i++) await delay(40);
            const frame = frames.find(candidate => candidate.token === token && candidate.jpeg);
            check(frame?.jpeg, `${label} must produce a JPEG`);
            const adjusted = await createImageBitmap(new Blob([frame!.jpeg! as Uint8Array<ArrayBuffer>]));
            decoded.drawImage(adjusted, 0, 0);
            adjusted.close();
            const [r, g, b] = decoded.getImageData(20, 20, 1, 1).data;
            check(passes(r, g, b), `${label} must change the JPEG pixels (${r}, ${g}, ${b})`);
        }

        const edgeContrast = async (token: number, sharpness: number) => {
            camera.configure({token, format: {...format, image: {...defaults, sharpness}}});
            for (let i = 0; i < 50 && !frames.some(frame => frame.token === token && frame.jpeg); i++) await delay(40);
            const frame = frames.find(candidate => candidate.token === token && candidate.jpeg);
            check(frame?.jpeg, 'Sharpness must produce a JPEG');
            const bitmap = await createImageBitmap(new Blob([frame!.jpeg! as Uint8Array<ArrayBuffer>]));
            decoded.drawImage(bitmap, 0, 0);
            bitmap.close();
            const edge = decoded.getImageData(232, 139, 16, 1).data;
            let peak = 0;
            for (let i = 4; i < edge.length; i += 4) peak = Math.max(peak, edge[i] - edge[i - 4]);
            return peak;
        };
        const originalEdge = await edgeContrast(20, 0);
        const sharpenedEdge = await edgeContrast(21, 255);
        check(sharpenedEdge > originalEdge + 5, `Sharpness must increase edge contrast (${originalEdge} to ${sharpenedEdge})`);

        const waitForFrame = async (token: number) => {
            for (let i = 0; i < 50 && !frames.some(frame => frame.token === token && frame.jpeg); i++) await delay(40);
            check(frames.some(frame => frame.token === token && frame.jpeg), `Camera request ${token} must produce a JPEG`);
        };
        const checkExposure = (mode: string, exposureTime?: number) => {
            const current = exposureChanges[exposureChanges.length - 1] as MediaTrackConstraints & {
                exposureMode: {exact: string}; exposureTime?: {exact: number};
            };
            check(current?.exposureMode.exact === mode && current.exposureTime?.exact === exposureTime &&
                (current.width as ConstrainULongRange).ideal === 640, `Expected exposure mode ${mode} at ${exposureTime}`);
        };
        check(exposureChanges.length === 0, 'Image-only settings should leave automatic exposure in control');
        camera.configure({token: 22, format: {...format, mainsFrequency: 50}});
        await waitForFrame(22);
        checkExposure('manual', 100);
        camera.configure({token: 23, format: {...format, mainsFrequency: 60}});
        await waitForFrame(23);
        checkExposure('manual', 83);
        camera.configure({token: 24, format});
        await waitForFrame(24);
        checkExposure('continuous');

        pauseExposure = true;
        camera.configure({token: 25, format: {...format, mainsFrequency: 50}});
        for (let i = 0; i < 50 && !resumeExposure; i++) await delay(20);
        check(resumeExposure, 'The exposure update must begin on the current video track');
        pauseExposure = false;
        camera.configure({token: 26, format: {...format, mainsFrequency: 60}});
        camera.configure({token: 27, format});
        resumeExposure!();
        await waitForFrame(27);
        checkExposure('continuous');
        check(!frames.some(frame => (frame.token === 25 || frame.token === 26) && frame.jpeg), 'Superseded exposure requests must drop their frames');

        rejectExposure = true;
        camera.configure({token: 28, format: {...format, mainsFrequency: 60}});
        await waitForFrame(28);
        check(exposureChanges.length === 6 && calls === 3 && failed === 1 && streams[1].active,
            'Exposure rejection must keep the original camera stream usable');

        rejectExposure = false;
        const checkWhiteBalance = (mode: string, temperature?: number) => {
            const current = exposureChanges[exposureChanges.length - 1] as MediaTrackConstraints & {
                whiteBalanceMode?: {exact: string}; colorTemperature?: {exact: number};
            };
            check(current?.whiteBalanceMode?.exact === mode && current.colorTemperature?.exact === temperature,
                `Expected white balance mode ${mode} at ${temperature}`);
        };
        const whiteBalance = {...defaults, whiteBalance: 1};
        camera.configure({token: 29, format: {...format, mainsFrequency: 50, image: whiteBalance}});
        await waitForFrame(29);
        checkWhiteBalance('manual', 5500);
        checkExposure('manual', 100);
        camera.configure({token: 30, format: {...format, mainsFrequency: 60, image: whiteBalance}});
        await waitForFrame(30);
        checkWhiteBalance('manual', 5500);
        checkExposure('manual', 83);

        camera.configure({token: 31, format: {...format, mainsFrequency: 60, image: {...whiteBalance, whiteBalance: 2}}});
        await waitForFrame(31);
        checkWhiteBalance('manual', 4200);
        checkExposure('manual', 83);
        rejectWhiteBalance = true;
        camera.configure({token: 32, format: {...format, mainsFrequency: 60, image: {...whiteBalance, whiteBalance: 3}}});
        await waitForFrame(32);
        checkWhiteBalance('manual', 3000);
        check(calls === 3 && failed === 1 && streams[1].active, 'White balance rejection must preserve camera capture');
        camera.configure({token: 33, format: {...format, mainsFrequency: 50, image: {...whiteBalance, whiteBalance: 0}}});
        await waitForFrame(33);
        checkWhiteBalance('continuous');
        checkExposure('manual', 100);

        camera.configure();
        const count = frames.length;
        await delay(100);
        check(!camera.active && !streams[1].active && frames.length === count, 'Closing a game must stop frame delivery');
    } finally {
        clearInterval(timer);
        camera.stop();
        for (const stream of streams) for (const track of stream.getTracks()) track.stop();
        if (original) Object.defineProperty(devices, 'getUserMedia', original);
        else Reflect.deleteProperty(devices, 'getUserMedia');
    }
}
