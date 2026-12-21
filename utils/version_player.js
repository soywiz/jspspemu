function versionPlayer(html, revision) {
    if (!revision) return html;
    if (!/^[0-9a-f]+$/i.test(revision)) throw new Error('Invalid Pages commit ID');
    const result = html.replace(/(href="(?:app\.css|favicon\.svg|manifest\.webmanifest|apple-touch-icon\.png)|src="app\.js)(?:\?v=[0-9a-f]+)?"/gi, `$1?v=${revision}"`);
    if (!result.includes(`href="app.css?v=${revision}"`) || !result.includes(`src="app.js?v=${revision}"`)) {
        throw new Error('Missing versioned player stylesheet or script');
    }
    return result;
}

module.exports = {versionPlayer};
