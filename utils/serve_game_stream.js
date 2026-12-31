// Serve only the image files explicitly selected at launch.
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');

const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range',
    'Cross-Origin-Resource-Policy': 'cross-origin',
};

function rangeOf(header, size) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
    if (!match || (!match[1] && !match[2]) || size === 0) return;
    const last = Number(match[2]);
    const start = match[1] ? Number(match[1]) : Math.max(0, size - last);
    const end = match[1] && match[2] ? Math.min(last, size - 1) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(last) ||
        start < 0 || start >= size || end < start || (!match[1] && last === 0)) return;
    return {start, end};
}

function createGameStreamServer(files) {
    const routes = new Map();
    for (const file of files) {
        const source = path.resolve(file);
        const route = '/games/' + encodeURIComponent(path.basename(source));
        if (routes.has(route)) throw new Error('Choose a unique filename for each image.');
        routes.set(route, source);
    }

    return http.createServer(async (request, response) => {
        const send = (status, headers) => response.writeHead(status, {...cors, ...headers});
        const source = routes.get(request.url.split('?', 1)[0]);
        if (!source) return send(404).end();
        if (request.method === 'OPTIONS') return send(204).end();
        if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, {Allow: 'GET, HEAD, OPTIONS'}).end();

        let file;
        try {
            file = await fs.open(source);
            const stat = await file.stat();
            if (!stat.isFile()) return send(404).end();
            const size = stat.size;
            const headers = {'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': size};
            const requestedRange = request.method === 'GET' ? request.headers.range : undefined;
            const range = requestedRange && rangeOf(requestedRange, size);
            if (requestedRange && !range) return send(416, {...headers, 'Content-Length': 0, 'Content-Range': 'bytes */' + size}).end();
            if (range) {
                headers['Content-Length'] = range.end - range.start + 1;
                headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
            }
            send(range ? 206 : 200, headers);
            if (request.method === 'HEAD') return response.end();
            await pipeline(file.createReadStream({...range, autoClose: false}), response);
        } catch (error) {
            if (response.headersSent) response.destroy();
            else send(error.code === 'ENOENT' ? 404 : 500).end();
        } finally {
            await file?.close().catch(() => {});
        }
    });
}

module.exports = {createGameStreamServer};

if (require.main === module) {
    const files = process.argv.slice(2);
    if (!files.length) throw new Error('Usage: node utils/serve_game_stream.js image.iso [image.chd ...]');
    const server = createGameStreamServer(files);
    server.listen(Number(process.env.PORT ?? 8767), '127.0.0.1', () => {
        for (const file of files) console.log(`http://127.0.0.1:${server.address().port}/games/${encodeURIComponent(path.basename(file))}`);
    });
}
