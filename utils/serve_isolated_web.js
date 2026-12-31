const http = require('node:http');
const esbuild = require('esbuild');

async function serve() {
    const port = Number(process.env.PORT ?? 8000);
    const build = await esbuild.context(require('./build_web'));
    const {hosts, port: targetPort} = await build.serve({servedir: 'dist', host: '127.0.0.1', port: 0});
    const host = hosts[0];
    const server = http.createServer((request, response) => {
        const upstream = http.request({host, port: targetPort, path: request.url, method: request.method,
            headers: {...request.headers, host: `${host}:${targetPort}`}}, asset => {
            const headers = {...asset.headers, 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'};
            const pathname = request.url?.split('?', 1)[0];
            if (pathname === '/' || pathname === '/index.html') headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
            response.writeHead(asset.statusCode, headers);
            asset.pipe(response);
        });
        upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
        request.pipe(upstream);
    });
    server.on('error', error => { console.error(error.message); void build.dispose(); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}

serve().catch(error => { console.error(error); process.exitCode = 1; });
