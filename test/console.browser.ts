// Bundle this file for the browser with --global-name=ConsoleTest. Run on a fresh
// launcher page without a running game so there is just one touch contributor.
import '../src/emu/global';
import {PspCtrlButtons as Button} from '../src/core/controller';
import {Html5Touch} from '../src/html5/Html5Touch';
import {padCommand} from '../src/ui/console_menu';
import {GameLibrary} from '../src/ui/game_library';

function check(value: boolean, message: string) {
    if (!value) throw new Error(message);
}

function checkWaveShape(motion: boolean) {
    // Sample in path coordinates so moving the entire SVG group cannot pass this check.
    const edges: number[][] = [];
    for (const selector of ['.tide > path', '.tide g path', '.swell > path']) {
        const path = document.querySelector<SVGPathElement>('#waves ' + selector)!;
        const animations = path.getAnimations();
        check(!!animations.length === motion, 'Respect motion preference for ' + selector);
        if (!motion) continue;
        const animation = animations[0];
        const original = animation.currentTime;
        const bend = (ms: number) => {
            animation.currentTime = ms;
            const length = path.getTotalLength();
            const y = (t: number) => path.getPointAtLength(length * t).y;
            return y(.1) - 2 * y(.25) + y(.4);
        };
        try {
            check(Math.abs(bend(0) - bend(3000)) > 5, 'The wave must change curvature in ' + selector);
            if (path.matches('g > path[stroke]')) {
                edges.push([0, 6000].map(ms => {
                    animation.currentTime = ms;
                    return path.getPointAtLength(path.getTotalLength() / 2).y;
                }));
            }
        } finally {
            animation.currentTime = original;
        }
    }
    if (motion) {
        const [first, second] = edges;
        check((first[0] - second[0]) * (first[1] - second[1]) < 0, 'The wave edges must cross as they travel');
    }
}

export function checkLauncher() {
    const key = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
    const pad = (index: number) => padCommand({buttons: Array.from({length: 16}, (_, i) => ({pressed: i === index})), axes: [0, 0]} as unknown as Gamepad);
    check(pad(10) === 'home' && pad(0) === 'enter' && pad(13) === 'down' && pad(14) === 'left', 'Gamepad navigation');
    check(!!document.querySelector('#games #choose-file[data-selected]'), 'Local files must be selected on startup');
    const marks = ['select-action', 'back-action'].map(id => {
        const face = document.querySelector('#' + id + ' svg');
        const mark = face?.querySelector('use');
        if (!face || !mark) throw new Error('Missing PSP button symbol in ' + id);
        const outer = face.getBoundingClientRect(), inner = mark.getBoundingClientRect();
        check(inner.width > 0 && Math.abs(outer.left + outer.right - inner.left - inner.right) < 1 &&
            Math.abs(outer.top + outer.bottom - inner.top - inner.bottom) < 1, 'Center each mark on its button');
        return inner;
    });
    check(Math.abs(marks[0].width - marks[1].width) < 1 && Math.abs(marks[0].height - marks[1].height) < 1,
        'Cross and circle should have the same visual size');
    // Finish the section's horizontal entrance before measuring vertical navigation.
    for (const animation of document.querySelector('#games')!.getAnimations()) animation.finish();
    const disc = document.querySelector('.disc')!.getBoundingClientRect();
    const games = document.getElementById('games')!.getBoundingClientRect();
    check(disc.x - games.x >= 20 && disc.y - games.y >= 18, 'The Games scrollport must leave room for the disc glow');
    const centers = () => Array.from(document.querySelectorAll('#games > .entry > :first-child'), icon => {
        const r = icon.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
    });
    const initial = centers();
    const aligned = () => centers().every(([x, y], i) =>
        Math.abs(x - initial[i][0]) < 1 && Math.abs(y - initial[i][1]) < 1);
    key('ArrowDown');
    check(!!document.querySelector('#install-game[data-selected]'), 'Install is the second action');
    const motion = matchMedia('(prefers-reduced-motion: no-preference)').matches;
    check(!!document.querySelector('#install-game')!.getAnimations({subtree: true}).length === motion,
        'The highlighted row must animate only with motion enabled');
    check(!!document.querySelector('#waves .tide')!.getAnimations().length === motion, 'Wave motion preference');
    checkWaveShape(motion);
    check(aligned(), 'The zoom must begin at each icon center');
    const changes = document.querySelector('#games')!.getAnimations({subtree: true});
    for (const change of changes) change.currentTime = 90;
    check(aligned(), 'Menu icons must stay centered during the transition');
    for (const change of changes) change.finish();
    check(aligned(), 'Selection must not move the surrounding rows');
    const install = document.getElementById('install') as HTMLDialogElement;
    document.getElementById('install-game')!.click();
    check(document.activeElement?.id === 'choose-install', 'Give the first install action focus');
    key('ArrowRight');
    check(document.activeElement?.id === 'install-url', 'Move to URL installation with the directional controls');
    install.close();
    key('ArrowRight');
    check(!!document.querySelector('#demos:not([hidden]) .demo[data-selected]'), 'Keyboard enters the demo list');
    key('ArrowRight');
    document.getElementById('show-backend')!.click();
    const backend = document.querySelector<HTMLSelectElement>('#cpu-backend')!;
    const choice = document.querySelector<HTMLButtonElement>('#choice [aria-pressed=true]')!;
    check(choice.textContent === backend.selectedOptions[0].text, 'Both selectors must display the same CPU backend');
    choice.click();
    key('Escape');
}

export function checkPresentationKeys() {
    const press = (key: string, extra: KeyboardEventInit = {}) => !document.body.dispatchEvent(
        new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...extra}));
    const fxaa = document.getElementById('toggle-fxaa')!;
    const fsr = document.getElementById('toggle-fsr')!;
    const original = [fxaa, fsr].map(button => button.getAttribute('aria-pressed'));
    try {
        check(!press('F6') && !press('F7'), 'Leave browser keys alone');
        for (const [index, key] of ['F8', 'F9'].entries()) {
            const button = [fxaa, fsr][index];
            const other = [fsr, fxaa][index];
            check(!press(key, {ctrlKey: true}), 'Ignore modified ' + key);
            check(press(key), 'Handle ' + key);
            const enabled = button.getAttribute('aria-pressed');
            check(enabled !== original[index], 'Toggle ' + button.id);
            check(other.getAttribute('aria-pressed') === original[1 - index], 'Keep ' + other.id);
            check(localStorage.getItem('jspspemu.' + button.id.slice(7)) === (enabled === 'true' ? 'on' : 'off'), 'Persist ' + key);
            press(key, {repeat: true});
            check(button.getAttribute('aria-pressed') === enabled, 'Ignore repeats');
            press(key);
        }
    } finally {
        [fxaa, fsr].forEach((button, i) => { if (button.getAttribute('aria-pressed') !== original[i]) button.click(); });
    }
}

export function checkLanguages() {
    const select = document.querySelector<HTMLSelectElement>('#language')!;
    const original = select.selectedIndex;
    const change = (index: number) => {
        document.getElementById('show-language')!.click();
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[index].click();
    };
    document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
    try {
        check(select.options.length === 13, 'Browser language and twelve explicit PSP languages');
        for (let id = 1; id < select.options.length; id++) {
            change(id);
            check(document.documentElement.lang === select.options[id].value, 'Update the menu language');
            check(localStorage.getItem('jspspemu.language') === select.value, 'Persist the language');
        }
        check(document.getElementById('stick-back')!.textContent === '返回', 'Localize dialog controls');
        change(4);
        check(document.querySelector('[aria-controls=games]')!.textContent!.trim() === 'Juegos', 'Restore Spanish');
        change(0);
        check(!localStorage.getItem('jspspemu.language'), 'Follow browser preferences again');
    } finally {
        change(original);
        document.querySelector<HTMLButtonElement>('[aria-controls=games]')!.click();
    }
}

export async function checkMemoryStick() {
    const modal = document.querySelector<HTMLDialogElement>('#stick')!;
    const folder = async (name: string) => {
        for (let i = 0; i < 80; i++) {
            const row = Array.from(modal.querySelectorAll('button.folder')).find(b => b.textContent === name);
            if (row) return row as HTMLButtonElement;
            await new Promise(resolve => setTimeout(resolve, 16));
        }
        throw new Error('Missing Memory Stick folder ' + name);
    };
    document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
    document.getElementById('show-stick')!.click();
    (await folder('PSP')).click();
    (await folder('SAVEDATA')).click();
    const back = () => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'd', bubbles: true, cancelable: true}));
    back();
    check(await folder('SAVEDATA') === document.activeElement, 'Back should restore the folder selection');
    back();
    check(await folder('PSP') === document.activeElement, 'Back should restore the root selection');
    back();
    check(!modal.open, 'Back closes the root');
    document.querySelector<HTMLButtonElement>('[aria-controls=games]')!.click();
}

// Use a disposable browser context. Verify actual byte counts and cancellation
// against the bundled ISO, without touching saves or connecting to Dropbox.
export async function checkInstall() {
    const library = new GameLibrary();
    const blob = await (await fetch('samples/cube.iso')).blob();
    const file = new File([blob], 'progress-' + crypto.randomUUID() + '.iso');
    const token = new AbortController();
    let written = 0;
    try {
        await library.install(file.name, file, token.signal, (bytes, total) => {
            check(total === file.size && bytes >= written && bytes <= total, 'Incorrect progress');
            written = bytes;
        });
        check(written === file.size, 'The progress bar must reach the actual size');
        check((await library.open(file.name)).size === file.size, 'The complete file must be playable');
        check((await library.info(file.name)).title === 'Cube sample', 'Preserve the metadata');
    } finally {
        await library.remove(file.name);
    }
    const large = new File(Array(32).fill(blob), file.name);
    await library.install(large.name, large, token.signal, (bytes, total) => {
        if (bytes > 0 && bytes < total) token.abort();
    }).catch(error => {
        if (error.name !== 'AbortError') throw error;
    });
    check(token.signal.aborted && !(await library.names()).includes(file.name), 'Cancelled installs cannot appear as games');
    let received = 0;
    try {
        await library.install(file.name, new Response(blob.stream()), new AbortController().signal, (bytes, total) => {
            if (!total) received = bytes;
        });
        check(received === blob.size, 'Count bytes even when the response has no Content-Length');
        check((await library.open(file.name)).size === blob.size, 'Save the complete streamed response');
    } finally {
        await library.remove(file.name);
    }
}

export function checkTouch() {
    const root = document.getElementById('touch-buttons')!;
    const player = document.getElementById('canvas_container')!;
    const home = document.getElementById('launcher')!;
    home.hidden = true;
    root.hidden = false;
    player.classList.add('has-touch-controls');
    const touch = new Html5Touch(root);
    const send = (type: string, id: number, selector: string, x = .5, y = .5) => {
        const el = root.querySelector(selector)!;
        const rect = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent(type, {pointerId: id, pointerType: 'touch', bubbles: true, cancelable: true,
            clientX: rect.left + rect.width * x, clientY: rect.top + rect.height * y}));
    };
    const cross = '[data-psp-button=cross]';
    const pad = '.touch-left .touch-grid';
    const stick = '[data-psp-stick]';
    const sample = () => { touch.computeFrame(); return touch.data.buttons; };
    touch.register();
    try {
        for (const button of root.querySelectorAll<HTMLButtonElement>('.touch-face button')) {
            const icon = button.querySelector('use');
            check(icon?.getAttribute('href') === '#psp-' + button.dataset.pspButton, 'Match the icon to the PSP input');
        }
        send('pointerdown', 1, cross);
        send('pointerup', 1, cross);
        check(sample() === Button.cross, 'A complete tap between frames must reach the PSP');
        check(sample() === 0, 'A tap must not stick');
        send('pointerdown', 2, pad, .82, .18);
        send('pointerdown', 3, cross);
        send('pointerdown', 4, stick, .9, .5);
        check(sample() === (Button.right | Button.up | Button.cross) && touch.data.lx > 245, 'Diagonal plus action plus analog');
        send('pointermove', 2, pad, .18, .5);
        send('pointerup', 3, cross);
        check(sample() === Button.left, 'Slide without lifting, release independent action');
        send('pointercancel', 2, pad);
        send('lostpointercapture', 4, stick);
        check(sample() === 0 && touch.data.lx === 128, 'Cancelled inputs must return to neutral');
    } finally {
        touch.unregister();
        home.hidden = false;
        root.hidden = true;
        player.classList.remove('has-touch-controls');
    }
}
