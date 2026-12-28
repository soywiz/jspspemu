const fs = require('fs');
const path = require('path');
const {versionPlayer} = require('./version_player');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

// Only rewrite the tracked HTML in the Cloudflare Pages build checkout.
// The custom domain can cache JS and CSS longer than the HTML entry point.
if (process.env.CF_PAGES_COMMIT_SHA) {
    const index = path.join(dist, 'index.html');
    const html = fs.readFileSync(index, 'utf8');
    fs.writeFileSync(index, versionPlayer(html, process.env.CF_PAGES_COMMIT_SHA));
}

function removeSymlink(destination) {
    try {
        if (fs.lstatSync(destination).isSymbolicLink()) fs.unlinkSync(destination);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

function copyAsset(source, destination) {
    removeSymlink(destination);
    if (fs.statSync(source).isDirectory()) {
        fs.mkdirSync(destination, { recursive: true });
        for (const entry of fs.readdirSync(source)) {
            copyAsset(path.join(source, entry), path.join(destination, entry));
        }
    } else {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(source, destination);
    }
}

// test.cso is an ISO parser fixture without a boot executable.
function listExecutables(directory, prefix = '') {
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const name = prefix + entry.name;
        if (entry.isDirectory()) {
            files.push(...listExecutables(path.join(directory, entry.name), name + '/'));
        } else if (entry.isFile() && name !== 'test.cso' && /\.(pbp|elf|prx|iso|cso|chd|zip)$/i.test(entry.name)) {
            files.push(name);
        }
    }
    return files;
}

const samples = path.join(root, 'data', 'samples');
copyAsset(path.join(root, 'src', 'ui', 'pwa'), dist);
copyAsset(path.join(root, 'src', 'ui', 'favicon.svg'), path.join(dist, 'favicon.svg'));
copyAsset(path.join(root, 'src', 'core', 'gpu', 'webgpu', 'anime4k', 'LICENSE'), path.join(dist, 'licenses', 'Anime4K', 'LICENSE'));
const outputSamples = path.join(dist, 'samples');
copyAsset(samples, outputSamples);
const catalog = listExecutables(samples).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
fs.writeFileSync(path.join(outputSamples, 'index.json'), JSON.stringify(catalog));
copyAsset(path.join(root, 'data', 'flash0'), path.join(dist, 'data', 'flash0'));

const decoderPackage = path.resolve(path.dirname(require.resolve('@swf2es/native/mp3')), '../..');
for (const name of ['LICENSE', 'LICENSE.third-party']) {
    copyAsset(path.join(decoderPackage, name), path.join(dist, 'licenses', 'swf2es-native', name));
}

const atrac3Decoder = path.dirname(require.resolve('carta3/package.json'));
copyAsset(path.join(atrac3Decoder, 'LICENSE'), path.join(dist, 'licenses', 'carta3', 'LICENSE'));

const avcDecoder = require.resolve('@enaium/openh264-kmp/openh264_wasm.wasm');
copyAsset(avcDecoder, path.join(dist, 'data', 'codecs', 'openh264.wasm'));
copyAsset(path.join(path.dirname(avcDecoder), 'LICENSE'), path.join(dist, 'licenses', 'openh264', 'LICENSE'));

const tlsEngine = require.resolve('@ai-ecoverse/wasm-tls-engine');
for (const name of ['slicc-tls-engine.mjs', 'slicc-tls-engine.wasm', 'roots.der']) {
    copyAsset(path.join(path.dirname(tlsEngine), name), path.join(dist, 'data', 'tls', name));
}
for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    copyAsset(path.resolve(path.dirname(tlsEngine), '..', name), path.join(dist, 'licenses', 'wasm-tls-engine', name));
}

for (const name of ['LICENSE-MIT', 'LICENSE-APACHE']) {
    copyAsset(path.join(root, 'src', 'me', 'aac', name), path.join(dist, 'licenses', 'aac', name));
}
