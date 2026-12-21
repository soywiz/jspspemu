// Sample each edge with the same cubic segments so SVG can interpolate the
// control points. A signed width makes the two edges trade places at a fold.
function ribbon(name: string, wavelength: number, phase: number, seconds: number) {
    const path = (angle: number, strand: number) => {
        const height = (x: number, side: number) => {
            const u = x * 2 * Math.PI / wavelength;
            // Reverse the main bend in place. A shorter wave takes over as
            // the crest and trough pass through the middle of the screen.
            const y = 490 + 112 * Math.cos(angle) * Math.sin(u + phase)
                + 58 * Math.sin(angle) * Math.cos(1.7 * u + phase - .5);
            const width = 54 * Math.cos(1.3 * u - angle + phase * .5);
            return y + side * width;
        };
        // Catmull-Rom tangents keep the slope continuous at each join.
        const edge = (side: number, step: number) => {
            const points = Array.from({length: 11}, (_, i) => height(800 + (i - 5) * step, side));
            let d = `${step > 0 ? 'M' : 'L'}${800 - 4 * step} ${points[1].toFixed(1)}`;
            for (let i = 1; i <= 8; i++) {
                const a = points[i] + (points[i + 1] - points[i - 1]) / 6;
                const b = points[i + 1] - (points[i + 2] - points[i]) / 6;
                const x = 800 + (i - 5) * step;
                d += `C${x + step / 3} ${a.toFixed(1)} ${x + 2 * step / 3} ${b.toFixed(1)} ${x + step} ${points[i + 1].toFixed(1)}`;
            }
            return d;
        };
        return edge(strand, 240) + (strand > -1 ? edge(-1, -240) + 'Z' : '');
    };
    const shape = (strand: number, attributes = '') => {
        const frames = Array.from({length: 24}, (_, i) => path(i * Math.PI / 12, strand));
        frames.push(frames[0]);
        return `<path d="${frames[0]}" ${attributes}>
            <animate attributeName="d" dur="${seconds}s" repeatCount="indefinite" values="${frames.join(';')}"/>
        </path>`;
    };
    // Nested translucent bands soften the inside of the sweeping edge.
    const bands = Array.from({length: 12}, (_, i) => shape(-1 + 2 * ((i + 1) / 12) ** 2)).join('');
    return `<g class="${name}">
        ${shape(-1, 'fill="none" stroke="url(#tide)" stroke-width="2" opacity=".65"')}
        <g fill="url(#tide)" fill-opacity=".027">${bands}</g>
    </g>`;
}

export function paintWaves(svg: SVGSVGElement, glints: SVGSVGElement) {
    let seed = 41;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    // Only the ribbons stretch. Place sparkles in viewport coordinates with
    // a single radius in CSS pixels, even on a narrow portrait display.
    const lights = Array.from({length: 80}, () =>
        `<circle cx="${random() * 100}%" cy="${random() * 100}%" r="${.55 + random() ** 3 * 1.5}" opacity="${.1 + random() * .44}"/>`).join('');
    svg.innerHTML = `<defs>
        <linearGradient id="tide"><stop stop-color="#fff"/><stop offset=".22" stop-color="#91dfff" stop-opacity=".16"/>
        <stop offset=".62" stop-color="#bffbff"/><stop offset="1" stop-color="#fff"/></linearGradient>
    </defs>
    ${ribbon('tide', 1930, .1, 10)}
    ${ribbon('swell', 2370, 2.45, 14)}`;
    glints.innerHTML = `<g class="lights" fill="white">${lights}</g>`;

    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = true;
    const sync = () => {
        if (visible && !reduced.matches) svg.unpauseAnimations();
        else svg.pauseAnimations();
    };
    reduced.addEventListener('change', sync);
    sync();
    return (home: boolean) => { visible = home; sync(); };
}
