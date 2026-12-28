const {execFileSync} = require('node:child_process');
const esbuild = require('esbuild');

function revision() {
    if (process.env.CF_PAGES_COMMIT_SHA) return process.env.CF_PAGES_COMMIT_SHA;
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    } catch {
        return 'dev';
    }
}

// Keep the build identity in the bundle itself, including when launched offline.
const options = {
    entryPoints: ['src/app.ts', 'src/emu/gpu_worker.ts', 'src/emu/emulator_worker.ts', 'src/emu/wasm_compiler_worker.ts',
        'src/html5/microphone_worklet.ts'],
    bundle: true, platform: 'browser', sourcemap: 'external', outdir: 'dist', entryNames: '[name]',
    define: {
        PLAYER_BUILD: JSON.stringify({revision: revision(), date: new Date().toISOString()}),
    },
};

module.exports = options;
if (require.main === module) esbuild.build(options).catch(() => { process.exitCode = 1; });
