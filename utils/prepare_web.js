const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function copyAsset(source, destination) {
    if (fs.existsSync(destination) && fs.realpathSync(destination) === fs.realpathSync(source)) return;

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

for (const sample of ['cube.elf', 'clut.pbp', 'controller.elf', 'minifire.elf', 'sprite.pbp', 'compilerPerf.pbp']) {
    const file = path.join('samples', sample);
    copyAsset(path.join(root, 'data', file), path.join(root, 'dist', file));
}
copyAsset(path.join(root, 'data', 'flash0'), path.join(root, 'dist', 'data', 'flash0'));
