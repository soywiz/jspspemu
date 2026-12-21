// Layer fine strands over two translucent ribbons. Animate the groups only
// while the launcher is on screen, without a JS render loop during play.
export function paintWaves(svg: SVGElement) {
    const path = (t: number) => `M-160 ${474 - t * 215}
        C305 ${45 + 520 * t}, 555 ${892 - t * 165}, 1020 ${538 + t * 33}
        S1480 ${303 + t * 333}, 1820 ${470 - t * 430}`;
    const strands = Array.from({length: 55}, (_, i) =>
        `<path d="${path(i / 54)}" stroke-opacity="${.13 + .36 * Math.pow(i / 54, 4)}"/>`).join('');
    let seed = 41;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const lights = Array.from({length: 108}, () =>
        `<circle cx="${random() * 1600}" cy="${random() * 900}" r="${.6 + random() ** 3 * 3}" fill="white" opacity="${.08 + random() * .52}"/>`).join('');
    svg.innerHTML = `<defs>
        <linearGradient id="tide"><stop stop-color="#fff"/><stop offset=".22" stop-color="#91dfff" stop-opacity=".16"/>
        <stop offset=".62" stop-color="#bffbff"/><stop offset="1" stop-color="#fff"/></linearGradient>
        <linearGradient id="ribbon" x2="0" y2="1"><stop stop-color="#ccffff" stop-opacity=".44"/>
        <stop offset=".65" stop-color="#90faff" stop-opacity=".04"/><stop offset="1" stop-color="#afffff" stop-opacity=".34"/></linearGradient>
    </defs>
    <g class="tide"><path d="${path(0)} L1820 660 C1380 130 1270 650 890 610 S180 230 -160 480Z" fill="url(#ribbon)" opacity=".55"/>
    <g stroke="url(#tide)" fill="none" stroke-width=".88">${strands}</g></g>
    <g class="swell" fill="none" stroke="url(#tide)">
        <path d="M-50 495 C436 345 716 810 1155 510 S1560 300 1710 360 Q1470 140 1180 471 C840 810 575 530 -50 495" fill="url(#ribbon)" opacity=".42"/>
        <path d="M-70 505 Q400 193 826 512 T1690 250" opacity=".32"/>
        <path d="M-50 405 C495 605 755 767 1120 524 S1500 220 1710 405" opacity=".68"/>
    </g><g class="lights">${lights}</g>`;
}
