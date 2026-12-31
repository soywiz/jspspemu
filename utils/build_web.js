const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {resolve} = require('node:path');
const esbuild = require('esbuild');

const compilerWorker = 'src/emu/wasm_compiler_worker.ts';

function revision() {
    if (process.env.CF_PAGES_COMMIT_SHA) return process.env.CF_PAGES_COMMIT_SHA;
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    } catch {
        return 'dev';
    }
}

const versionWasmArtifacts = {
    name: 'wasm-artifact-version',
    setup(build) {
        build.onLoad({filter: /wasm_compiler_artifact_version\.ts$/}, async () => {
            const absWorkingDir = build.initialOptions.absWorkingDir ?? process.cwd();
            // Bundle the compiler and its dependencies without the release metadata.
            const {outputFiles, metafile} = await esbuild.build({
                absWorkingDir, entryPoints: [compilerWorker], bundle: true, platform: 'browser',
                metafile: true, write: false,
            });
            const version = createHash('sha256').update(outputFiles[0].contents).digest('hex');
            return {
                contents: `export const wasmCompilerArtifactVersion = ${JSON.stringify(version)};`,
                loader: 'ts',
                watchFiles: Object.keys(metafile.inputs).map(file => resolve(absWorkingDir, file)),
            };
        });
    },
};

const embedOrigins = (process.env.JSPSPEMU_EMBED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean).map(value => {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.href !== url.origin + '/') {
        throw new Error('JSPSPEMU_EMBED_ORIGINS requires exact HTTP or HTTPS origins.');
    }
    return url.origin;
});

// Keep the build identity in the bundle itself, including when launched offline.
const options = {
    entryPoints: ['src/app.ts', 'src/emu/gpu_worker.ts', 'src/emu/emulator_worker.ts', compilerWorker,
        'src/html5/microphone_worklet.ts'],
    bundle: true, platform: 'browser', sourcemap: 'external', outdir: 'dist', entryNames: '[name]',
    plugins: [versionWasmArtifacts],
    define: {
        PLAYER_BUILD: JSON.stringify({revision: revision(), date: new Date().toISOString()}),
        PLAYER_EMBED_ORIGINS: JSON.stringify(embedOrigins),
    },
};

module.exports = options;
if (require.main === module) esbuild.build(options).catch(() => { process.exitCode = 1; });
