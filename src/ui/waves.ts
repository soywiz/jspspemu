// Sample each edge with the same cubic segments so CSS can interpolate the
// control points. A signed width makes the two edges trade places at a fold.
function ribbon(name: string, wavelength: number, phase: number) {
    const path = (angle: number, strand: number) => {
        const height = (x: number, side: number) => {
            const u = x * 2 * Math.PI / wavelength;
            const y = 490 + 89 * Math.sin(u - angle + phase) + 32 * Math.sin(u * .7 + angle);
            const width = 64 * Math.cos(1.3 * u - angle + phase * .5);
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
    const shape = (strand: number) => {
        const frames = Array.from({length: 8}, (_, i) => path(i * Math.PI / 4, strand));
        const style = frames.map((d, i) => `--wave-${i}:path('${d}')`).join(';');
        return `d="${frames[0]}" style="${style}"`;
    };
    // Nested translucent bands soften the inside of the sweeping edge.
    const bands = Array.from({length: 14}, (_, i) =>
        `<path ${shape(-1 + 2 * ((i + 1) / 14) ** 2)}/>`).join('');
    return `<g class="${name}">
        <path ${shape(-1)} fill="none" stroke="url(#tide)" stroke-width="2" opacity=".65"/>
        <g fill="url(#tide)" fill-opacity=".023">${bands}</g>
    </g>`;
}

export function paintWaves(svg: SVGElement) {
    let seed = 41;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const lights = Array.from({length: 108}, () =>
        `<circle cx="${random() * 1600}" cy="${random() * 900}" r="${.6 + random() ** 3 * 3}" fill="white" opacity="${.08 + random() * .52}"/>`).join('');
    svg.innerHTML = `<defs>
        <linearGradient id="tide"><stop stop-color="#fff"/><stop offset=".22" stop-color="#91dfff" stop-opacity=".16"/>
        <stop offset=".62" stop-color="#bffbff"/><stop offset="1" stop-color="#fff"/></linearGradient>
    </defs>
    ${ribbon('tide', 1930, .1)}
    ${ribbon('swell', 2370, 2.45)}
    <g class="lights">${lights}</g>`;
}
