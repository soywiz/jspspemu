import {LoggerLevel, loggerPolicies} from '../global/utils';

export const consoleLogLevels = {
    debug: LoggerLevel.DEBUG, info: LoggerLevel.INFO, log: LoggerLevel.LOG,
    warn: LoggerLevel.WARN, error: LoggerLevel.ERROR, off: 'off',
} as const;
export type ConsoleLogLevel = keyof typeof consoleLogLevels;

export function setConsoleLogLevel(level: ConsoleLogLevel) {
    if (!Object.prototype.hasOwnProperty.call(consoleLogLevels, level)) throw new RangeError('Unknown log level.');
    const value = consoleLogLevels[level];
    loggerPolicies.disableAll = value === 'off';
    if (value !== 'off') loggerPolicies.minLogLevel = value;
}

interface FrameSample {
    session: number;
    presented: number;
    generated: number;
    vblanks: number;
    flips: number;
}

export async function samplePerformance(read: () => FrameSample | undefined, durationMs = 3000) {
    if (!Number.isFinite(durationMs) || durationMs < 250 || durationMs > 30000) {
        throw new RangeError('Measurement duration must be between 250 and 30000 milliseconds.');
    }
    const start = read();
    if (!start) throw new Error('Resume a game in a visible tab before measuring performance.');
    const time = performance.now();
    const windows = [];
    let previous = start, previousTime = time;
    while (previousTime - time < durationMs) {
        await new Promise(resolve => setTimeout(resolve, Math.min(250, durationMs + time - previousTime)));
        const now = performance.now(), current = read();
        if (!current || current.session !== start.session || current.presented < previous.presented ||
            current.vblanks < previous.vblanks) {
            throw new Error('The active game changed, paused or became hidden during the measurement.');
        }
        windows.push({
            elapsedMs: now - previousTime,
            frames: current.presented - previous.presented,
            generatedFrames: current.generated - previous.generated,
            vblanks: current.vblanks - previous.vblanks,
            flips: current.flips - previous.flips,
        });
        previous = current;
        previousTime = now;
    }
    const elapsedMs = previousTime - time;
    const frames = previous.presented - start.presented, generatedFrames = previous.generated - start.generated;
    return {elapsedMs, frames, fps: frames * 1000 / elapsedMs, generatedFrames,
        vblanks: previous.vblanks - start.vblanks, flips: previous.flips - start.flips, windows};
}

export async function captureConsoleScreenshot(canvas: HTMLCanvasElement): Promise<Blob> {
    // Taking an immediate 2D copy works for a WebGPU canvas presented by a worker.
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d');
    if (!context) throw new Error('Cannot create a screenshot canvas.');
    context.drawImage(canvas, 0, 0);
    return new Promise((resolve, reject) => {
        copy.toBlob(blob => blob ? resolve(blob) : reject(new Error('Cannot encode the screenshot.')), 'image/png');
    });
}
