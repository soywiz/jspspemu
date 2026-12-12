const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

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

// Replace the symlink used by older local checkouts with real files for deployment.
removeSymlink(path.join(dist, 'samples'));
const samples = [
    'cube.elf', 'clut.pbp', 'controller.elf', 'minifire.elf', 'sprite.pbp', 'compilerPerf.pbp',
    'reflection.pbp', 'TrigWars.zip', 'Doom.zip',
];
for (const sample of samples) {
    copyAsset(path.join(root, 'data', 'samples', sample), path.join(dist, 'samples', sample));
}
copyAsset(path.join(root, 'data', 'flash0'), path.join(dist, 'data', 'flash0'));
