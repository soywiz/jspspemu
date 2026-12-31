// Bundle this file for the browser with --global-name=ConsoleTest. Run on a fresh
// launcher page without a running game so there is just one touch contributor.
import '../src/emu/global';
import {PspCtrlButtons as Button} from '../src/core/controller';
import {Html5Touch} from '../src/html5/Html5Touch';
import {padCommand} from '../src/ui/console_menu';
import {GameLibrary} from '../src/ui/game_library';
import {ArtworkCache, artworkFilter, artworkKey} from '../src/ui/artwork_scaler';

function check(value: boolean, message: string) {
    if (!value) throw new Error(message);
}

// Run with a bundled demo playing and touch controls enabled.
export async function checkTouchControlsWithPhysicalInput(mobile: boolean) {
    const root = document.getElementById('touch-buttons')!;
    const screen = document.getElementById('player-screen')!;
    const player = document.getElementById('canvas_container')!;
    const buttons = Array.from({length: 17}, () => ({pressed: false}));
    const pad = {index: 0, connected: true, buttons, axes: [.6, 0]};
    const previousPads = Object.getOwnPropertyDescriptor(navigator, 'getGamepads');
    Object.defineProperty(navigator, 'getGamepads', {configurable: true, value: () => [pad]});
    const sample = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pointer = (pointerType: string) => screen.dispatchEvent(new PointerEvent('pointerdown', {pointerType, bubbles: true}));
    const key = () => screen.dispatchEvent(new KeyboardEvent('keydown', {key: 'x', bubbles: true}));
    const faceButton = root.querySelector('[data-psp-button=cross]')!;
    const contact = (type: string) => faceButton.dispatchEvent(new PointerEvent(type,
        {pointerType: 'touch', pointerId: 7, bubbles: true, cancelable: true}));
    const visible = (shown: boolean, message: string) => {
        check(root.hidden !== shown && player.classList.contains('has-touch-controls') === shown, message);
    };
    try {
        await sample();
        visible(true, 'A connected pad and analog movement leave the touch controls visible');
        contact('pointerdown');
        check(faceButton.hasAttribute('data-pressed'), 'A touch contact presses the virtual button');
        buttons[2].pressed = true;
        await sample();
        visible(!mobile, 'A physical gamepad button hides touch controls on mobile only');
        check(faceButton.hasAttribute('data-pressed') !== mobile, 'Hiding the touch controls releases held contacts');
        contact('pointerup');
        pointer('mouse');
        visible(!mobile, 'A mouse click does not restore touch controls');
        pointer('touch');
        await sample();
        visible(true, 'A touch restores the controls even with the previous button still held');
        buttons[6].pressed = true;
        await sample();
        visible(!mobile, 'A newly pressed button can hide the controls again');
        pointer('touch');
        key();
        visible(!mobile, 'Physical keyboard input hides touch controls on mobile only');
        document.getElementById('toggle-touch')!.click();
        pointer('touch');
        visible(false, 'A touch respects the disabled preference');
        document.getElementById('toggle-touch')!.click();
        visible(true, 'Manually enabling touch controls shows them immediately');
    } finally {
        contact('pointerup');
        if (previousPads) Object.defineProperty(navigator, 'getGamepads', previousPads);
        else Reflect.deleteProperty(navigator, 'getGamepads');
    }
}

// Run during gameplay, including with a narrow touch viewport.
export function checkFastForward() {
    const button = document.querySelector<HTMLButtonElement>('.system-bar #fast-forward')!;
    const pressed = () => button.getAttribute('aria-pressed') === 'true';
    const player = document.querySelector('.player')!;
    check(button.offsetWidth > 0 && !!button.getAttribute('aria-label') && !pressed(), 'Start at normal speed');
    button.click();
    check(pressed(), 'Enable fast-forward');
    player.classList.add('idle');
    const rect = button.getBoundingClientRect();
    check(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button,
        'The active speed toggle must remain usable when the bar fades');
    button.click();
    check(!pressed(), 'A second tap restores normal speed');
    button.click();
    document.getElementById('home-button')!.click();
    check(!pressed() && !button.offsetWidth, 'Return to normal speed on the launcher');
    document.getElementById('resume')!.click();
    check(button.offsetWidth > 0 && !pressed(), 'Resume at normal speed');
}

// Run during gameplay on a desktop viewport with the pointer outside the other controls.
export async function checkFrameRatePin() {
    const player = document.querySelector('.player')!;
    const counter = document.querySelector<HTMLButtonElement>('#frame-rate')!;
    const menu = document.getElementById('home-button')!;
    const pressed = () => counter.getAttribute('aria-pressed');
    const idle = async () => {
        player.classList.add('idle');
        getComputedStyle(counter).opacity;
        await Promise.all([counter, menu].flatMap(element => element.getAnimations().map(animation => animation.finished)));
    };
    check(counter instanceof HTMLButtonElement && pressed() === 'false' && !counter.hidden,
        'Start with an unpinned FPS button');
    counter.click();
    check(pressed() === 'true', 'Pin the counter');
    await idle();
    check(getComputedStyle(menu).opacity === '0' && getComputedStyle(counter).opacity === '1',
        'The pinned counter must be visible while the rest of the bar fades');
    const {x, y, width, height} = counter.getBoundingClientRect();
    check(document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') === counter,
        'The pinned counter must remain clickable');
    counter.click();
    check(pressed() === 'false', 'Unpin the counter on the second click');
    await idle();
    check(getComputedStyle(counter).opacity === '0' && getComputedStyle(counter).pointerEvents === 'none',
        'An unpinned counter must fade with the other controls');
}

// Run with a bundled demo playing on an empty test Memory Stick.
export async function checkQuickStates() {
    const dialog = document.querySelector<HTMLDialogElement>('#state-dialog')!;
    const slot = document.querySelector<HTMLSelectElement>('#save-state-slot')!;
    const save = document.querySelector<HTMLButtonElement>('.system-bar #quick-save');
    const load = document.querySelector<HTMLButtonElement>('.system-bar #quick-load');
    if (!save || !load) throw new Error('Missing quick state buttons in the player bar');
    const status = document.getElementById('player-status')!;
    const select = (value: string) => {
        document.getElementById('show-states')!.click();
        check(dialog.open, 'Keep the state picker available');
        slot.value = value;
        slot.dispatchEvent(new Event('change'));
        dialog.close();
        check(document.getElementById('current-slot')!.textContent === value, 'Display the selected slot');
        for (const button of [save, load]) {
            check(!!button.getAttribute('aria-label')?.includes(value), 'Announce which slot will be affected');
        }
    };
    const run = async (button: HTMLButtonElement) => {
        button.click();
        check(!dialog.open && save.disabled && load.disabled && slot.disabled, 'Lock state actions without opening the picker');
        const deadline = performance.now() + 15000;
        while (save.disabled && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        check(!save.disabled && !dialog.open && status.dataset.state === 'ok' && !!status.textContent?.endsWith(' 4'),
            'Complete the operation in slot 4');
        return status.textContent;
    };
    select('4');
    check(!save.disabled && load.disabled, 'An empty slot can only be saved');
    const saved = await run(save);
    check(!load.disabled, 'Enable quick load after saving');
    select('3');
    check(load.disabled, 'Do not load the last save when another slot is selected');
    select('4');
    check(!load.disabled && await run(load) !== saved, 'Restore from the selected slot');
    const player = document.querySelector('.player')!;
    if (player.classList.contains('has-touch-controls') && matchMedia('(orientation: portrait)').matches) {
        const idle = player.classList.contains('idle');
        player.classList.add('idle');
        try {
            for (const button of [save, load]) {
                const rect = button.getBoundingClientRect();
                check(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button,
                    'Visible portrait controls must receive the first tap after idle');
            }
        } finally {
            player.classList.toggle('idle', idle);
        }
    }
}

// Run with a bundled demo playing on an empty test Memory Stick.
export async function checkInputRemapping(readButtons: () => number) {
    const dialog = document.querySelector<HTMLDialogElement>('#controls-dialog')!;
    const screen = document.getElementById('player-screen')!;
    const status = document.getElementById('player-status')!;
    const stateSlot = document.querySelector<HTMLSelectElement>('#save-state-slot')!;
    const save = document.querySelector<HTMLButtonElement>('#quick-save')!;
    const load = document.querySelector<HTMLButtonElement>('#quick-load')!;
    const buttons = Array.from({length: 19}, () => ({pressed: false}));
    const pad = {index: 0, connected: true, buttons, axes: [0, 0, 0, 0]};
    const previousPads = Object.getOwnPropertyDescriptor(navigator, 'getGamepads');
    Object.defineProperty(navigator, 'getGamepads', {configurable: true, value: () => [pad]});
    const sample = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const cell = (device: string, action: string) => dialog.querySelector<HTMLButtonElement>(`[data-device=${device}][data-action=${action}]`)!;
    const key = (target: HTMLElement, letter: string, type = 'keydown') => target.dispatchEvent(new KeyboardEvent(type, {
        key: letter.toLowerCase(), code: `Key${letter}`, bubbles: true, cancelable: true,
    }));
    const setPad = async (index: number, pressed: boolean) => { buttons[index].pressed = pressed; await sample(); };
    const selection = () => { stateSlot.value = '4'; stateSlot.dispatchEvent(new Event('change')); };
    const complete = async () => {
        const deadline = performance.now() + 15000;
        while (save.disabled && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        check(!save.disabled && !load.disabled && status.dataset.state === 'ok' && !!status.textContent?.endsWith(' 4'),
            'Complete the snapshot operation in the selected slot');
        return status.textContent;
    };
    try {
        document.getElementById('home-button')!.click();
        document.getElementById('show-controls')!.click();
        check(dialog.open && cell('keyboard', 'quickSave').textContent === 'F2', 'Open bindings with the current defaults');
        cell('keyboard', 'cross').click();
        key(dialog, 'Z');
        check(cell('keyboard', 'cross').textContent === 'Z', 'Assign a keyboard button');
        cell('keyboard', 'quickSave').click();
        key(dialog, 'U');
        cell('keyboard', 'quickLoad').click();
        key(dialog, 'O');
        check(save.getAttribute('aria-keyshortcuts') === 'U' && load.getAttribute('aria-keyshortcuts') === 'O', 'Update the quick snapshot tooltips');
        for (const [action, index] of [['cross', 7], ['quickSave', 17], ['quickLoad', 18], ['home', 0]] as const) {
            cell('gamepad', action).click();
            await sample();
            await setPad(index, true);
            check(dialog.open && !!document.getElementById('binding-capture')!.hidden, 'Capture a gamepad button without activating the dialog');
            await setPad(index, false);
        }
        dialog.close();
        document.getElementById('resume')!.click();
        selection();
        check(load.disabled, 'Keep quick load unavailable for an empty slot');
        screen.dispatchEvent(new KeyboardEvent('keydown', {key: 'F2', code: 'F2', bubbles: true, cancelable: true}));
        check(!save.disabled, 'Release the old keyboard shortcut after remapping');
        await setPad(0, true);
        check(!document.getElementById('launcher')!.hidden, 'The remapped menu button opens the menu without activating Resume');
        await setPad(0, false);
        document.getElementById('resume')!.click();
        key(screen, 'Z');
        await sample();
        check((readButtons() & Button.cross) !== 0, 'Send the remapped key to the PSP');
        key(screen, 'Z', 'keyup');
        await setPad(7, true);
        check((readButtons() & Button.cross) !== 0 && (readButtons() & Button.volumeDown) === 0, 'Send the remapped gamepad button to the PSP');
        await setPad(7, false);
        key(screen, 'U');
        check(save.disabled, 'Start saving immediately with the remapped keyboard shortcut');
        const saved = await complete();
        await setPad(18, true);
        check(save.disabled || status.textContent !== saved, 'Start loading with the remapped gamepad shortcut');
        const loaded = await complete();
        check(saved !== loaded, 'Load the saved slot');
        await setPad(18, false);
        await setPad(17, true);
        check(save.disabled || status.textContent !== loaded, 'Use gamepad quick save');
        await setPad(17, false);
        await complete();
        key(screen, 'O');
        check(save.disabled, 'Use keyboard quick load');
        await complete();
    } finally {
        if (previousPads) Object.defineProperty(navigator, 'getGamepads', previousPads);
        else Reflect.deleteProperty(navigator, 'getGamepads');
    }
}

// Run during gameplay on a fresh isolated player.
export async function checkCpuBackendResume(guestFrame: () => Promise<number>) {
    const backend = document.querySelector<HTMLSelectElement>('#cpu-backend')!;
    const choice = document.querySelector<HTMLButtonElement>('#show-backend')!;
    const game = document.getElementById('player-game')!;
    const gameName = game.textContent;
    const stateSlots = document.querySelector<HTMLSelectElement>('#save-state-slot')!;
    const activeSlots = () => Array.from(stateSlots.options, option => option.text).join('\n');
    const savedSlots = activeSlots(), selectedSlot = stateSlots.value;
    const currentBackend = backend.value;
    check(!!gameName && !backend.disabled, 'Start with a running game');
    for (const next of ['wasm', 'interpreter', 'javascript', currentBackend]) {
        if (next === backend.value || Array.from(backend.options).find(option => option.value === next)?.disabled) continue;
        const frame = await guestFrame();
        document.getElementById('home-button')!.click();
        document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
        choice.click();
        const index = Array.from(backend.options).findIndex(option => option.value === next);
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[index].click();
        check(backend.disabled && choice.disabled, 'Lock the CPU selector while transferring the game');
        check(!document.querySelector<HTMLDialogElement>('#confirm-action')!.open, 'Switch directly from Settings');
        const deadline = performance.now() + 20000;
        while (backend.disabled && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        check(!backend.disabled && backend.value === next && localStorage.getItem('jspspemu.cpuBackend') === next,
            'Apply and remember the CPU backend after restoring the state');
        check(document.getElementById('launcher')!.hidden && game.textContent === gameName, 'Return to the same game');
        check(await guestFrame() >= frame, 'Restore the guest clock instead of replaying startup');
        check(stateSlots.value === selectedSlot && activeSlots() === savedSlots, 'Keep the state slots unchanged');
    }
}

// Run during gameplay on a fresh isolated player with a demo that uses split workers in automatic mode.
export async function checkGeWorkerResume(guestFrame: () => Promise<number>, separateGe: () => boolean) {
    const worker = document.querySelector<HTMLSelectElement>('#ge-worker')!;
    const choice = document.querySelector<HTMLButtonElement>('#show-ge-worker')!;
    const game = document.getElementById('player-game')!;
    const gameName = game.textContent;
    const slots = document.querySelector<HTMLSelectElement>('#save-state-slot')!;
    const slotState = () => [slots.value, ...Array.from(slots.options, option => option.text)].join('\n');
    const beforeSlots = slotState();
    check(!!gameName && worker.value === 'auto' && separateGe(), 'Start in the automatic worker mode');
    for (const next of ['unified', 'split', 'auto']) {
        const frame = await guestFrame();
        document.getElementById('home-button')!.click();
        document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
        choice.click();
        const index = Array.from(worker.options).findIndex(option => option.value === next);
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[index].click();
        check(worker.disabled && choice.disabled, 'Lock the graphics worker selector while transferring the game');
        const deadline = performance.now() + 20000;
        while (worker.disabled && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        check(!worker.disabled && worker.value === next && localStorage.getItem('jspspemu.geWorker') === next,
            'Apply and remember the worker mode after restoring the state');
        check(separateGe() === (next !== 'unified'), 'Start only the workers for the selected mode');
        check(document.getElementById('launcher')!.hidden && game.textContent === gameName, 'Return to the same game');
        check(await guestFrame() >= frame && slotState() === beforeSlots, 'Restore guest progress and retain the save slots');
    }
}

// Run on a fresh isolated player after the demo catalog loads.
export async function checkWorkerFailure() {
    const WorkerClass = window.Worker;
    const title = document.title;
    const demo = Array.from(document.querySelectorAll<HTMLButtonElement>('#demo-list button'))
        .find(button => button.querySelector('.demo-name')?.textContent === 'lights.pbp')!;
    let ge: Worker | undefined;
    window.Worker = class extends WorkerClass {
        constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            if (String(url).includes('gpu_worker.js')) ge = this;
        }
    };
    try {
        demo.click();
        const deadline = performance.now() + 10000;
        while (!document.querySelector('.player.playing')) {
            if (performance.now() > deadline) throw new Error('Lights did not start');
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        check(!!ge, 'Expected split workers');
        document.getElementById('show-states')!.click();
        ge!.dispatchEvent(new ErrorEvent('error', {message: 'Test GE failure'}));
        const dialog = document.querySelector<HTMLDialogElement>('#psp-system-dialog')!;
        check(dialog.open && dialog.textContent!.includes('Test GE failure'), 'Report a fatal worker error');
        check(!dialog.closest('[inert]'), 'The launcher must not disable the error dialog');
        dialog.querySelector<HTMLButtonElement>('[data-answer=yes]')!.click();
        check(!!document.querySelector('.player.home') && !document.querySelector('dialog[open]'), 'Return to the launcher');
        check(!document.querySelector('#resume:not([hidden]), #close-game:not([hidden])'), 'Discard dead session');
        check(document.title === title && !location.hash && demo.getAttribute('aria-current') === 'false', 'Clear the previous launch');
    } finally {
        window.Worker = WorkerClass;
    }
}

function checkWaveShape(motion: boolean) {
    const light = document.querySelector<SVGCircleElement>('.lights circle')!.getScreenCTM()!;
    check(Math.abs(Math.hypot(light.a, light.b) - Math.hypot(light.c, light.d)) < .001,
        'The launcher lights must stay round at every aspect ratio');
    const svg = document.querySelector<SVGSVGElement>('#waves')!;
    check(svg.animationsPaused() === !motion, 'Wave motion preference');
    const wallpaper = svg.parentElement!.getBoundingClientRect();
    const path = svg.querySelector<SVGPathElement>('.tide > path')!;
    const matrix = path.getScreenCTM()!;
    const span = matrix.d * svg.viewBox.baseVal.height;
    if (matchMedia('(orientation: portrait)').matches) {
        check(span <= wallpaper.width && span >= wallpaper.width * .7, 'Portrait wave amplitude follows the screen width');
    } else {
        check(Math.abs(span - wallpaper.height) < 1, 'Landscape keeps the full wave amplitude');
    }
    check(Math.abs(matrix.f + 490 * matrix.d - (wallpaper.top + wallpaper.height * 490 / 900)) < 1,
        'The ribbon center stays at the same height when its amplitude changes');
    if (!motion) return;

    // Sample at fixed x coordinates, independently of any group transforms.
    const height = (selector: string, x: number) => {
        const path = svg.querySelector<SVGPathElement>(selector)!;
        let lo = 0, hi = path.getTotalLength();
        for (let i = 0; i < 14; i++) {
            const mid = (lo + hi) / 2;
            if (path.getPointAtLength(mid).x < x) lo = mid;
            else hi = mid;
        }
        return path.getPointAtLength(hi).y;
    };
    const original = svg.getCurrentTime();
    svg.pauseAnimations();
    try {
        const [start, middle, end] = [0, 2.5, 5].map(time => {
            svg.setCurrentTime(time);
            const left = height('.tide > path', 400), right = height('.tide > path', 1300);
            const center = height('.tide > path', 800);
            return {left, right, bend: center - (left + right) / 2, gap: center - height('.swell > path', 800)};
        });
        check(start.left - end.left > 150 && end.right - start.right > 150, 'Crests and troughs must exchange height');
        check(Math.abs(start.bend - middle.bend) > 40, 'The wave must change curvature');
        check(start.gap * end.gap < 0, 'The two ribbons must cross');
    } finally {
        svg.setCurrentTime(original);
        svg.unpauseAnimations();
    }
}

export function checkBackdrop() {
    const install = document.querySelector<HTMLDialogElement>('#install')!;
    const url = document.querySelector<HTMLDialogElement>('#url-dialog')!;
    const back = url.querySelector<HTMLButtonElement>('form[method=dialog] button')!;
    const tap = (pointerType: string, start: number, end = start, y?: number) => {
        for (const type of ['pointerdown', 'pointerup', 'click']) {
            const pos = type === 'pointerdown' ? start : end;
            url.dispatchEvent(new PointerEvent(type, {bubbles: true, isPrimary: true, pointerType, clientX: pos, clientY: y ?? pos}));
        }
    };
    document.getElementById('install-game')!.click();
    document.getElementById('install-url')!.click();
    const {left, top} = url.getBoundingClientRect();
    tap('mouse', 1);
    tap('touch', left + 2, left + 2, top + 2);
    tap('touch', left + 2, left - 2, top + 2);
    tap('touch', 1, 50);
    check(url.open, 'Only a touch tap on the backdrop goes back');
    back.disabled = true;
    tap('touch', 1);
    check(url.open, 'Respect a disabled Back button');
    back.disabled = false;
    tap('touch', 1);
    check(!url.open && install.open, 'One outside tap goes back exactly one level');
    install.close();
}

export function checkTabSwipe() {
    const active = () => document.querySelector('.tabs [aria-pressed=true]')?.getAttribute('aria-controls');
    const drag = (target: string, dx: number, dy = 0, pointerType = 'touch', cancel = false) => {
        const node = document.querySelector<HTMLElement>(target)!;
        const send = (type: string, x: number, y: number) => node.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType,
            clientX: 160 + x, clientY: 220 + y
        }));
        send('pointerdown', 0, 0);
        send('pointermove', dx, dy);
        send(cancel ? 'pointercancel' : 'pointerup', dx, dy);
    };
    drag('#install-game', -100, 8);
    check(active() === 'demos', 'Swipe left over a row to advance one section');
    drag('#demo-search', -120);
    drag('#demo-list', 60, 110);
    drag('#launcher', -12);
    drag('#launcher', -100, 0, 'mouse');
    drag('#launcher', -100, 0, 'touch', true);
    check(active() === 'demos', 'Ignore editing, vertical scrolling, taps, mouse drags and cancelled touches');
    drag('#demo-list', -140);
    check(active() === 'settings', 'Swipe over the scrolling demo list');
    const modal = document.querySelector<HTMLDialogElement>('#cloud')!;
    modal.showModal();
    drag('#launcher', 120);
    modal.close();
    check(active() === 'settings', 'Dialogs block section swipes');
    drag('#launcher', 100);
    check(active() === 'demos', 'Swipe right to return to the previous section');
    drag('#launcher', 100);
    drag('#launcher', 100);
    check(active() === 'about', 'Swiping wraps like the D-pad');
    drag('#launcher', -100);
    check(active() === 'games', 'Return to Games');
}

// Set up an installed copy of the bundled Lights sample with silent preview media.
export async function installLongPressPreview() {
    const source = await (await fetch('samples/lights.pbp')).arrayBuffer();
    const original = new DataView(source);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#287d9e';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const preview = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
    const parts = Array.from({length: 8}, (_, index) => {
        if (index === 4) return preview;
        if (index === 2 || index === 5) return new Blob();
        const from = original.getUint32(8 + index * 4, true);
        const to = index === 7 ? source.byteLength : original.getUint32(12 + index * 4, true);
        return new Blob([source.slice(from, to)]);
    });
    const header = new DataView(source.slice(0, 40));
    let offset = header.byteLength;
    for (const [index, part] of parts.entries()) {
        header.setUint32(8 + index * 4, offset, true);
        offset += part.size;
    }
    const bytes = await new Blob([header, ...parts]).arrayBuffer();
    const file = new File([bytes], 'qa-preview.pbp');
    localStorage.setItem(artworkKey, 'off');
    await new GameLibrary().install(file.name, file, new AbortController().signal, () => {});
}

export async function checkLongPressPreview() {
    const row = document.querySelector<HTMLElement>('#installed-games .entry[title="qa-preview.pbp"]')!;
    const choose = document.getElementById('choose-file')!;
    const launcher = document.getElementById('launcher')!;
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const background = () => launcher.querySelector('.game-art .background');
    const send = (type: string, dy = 0, pointerType = 'touch') => row.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType, clientX: 40, clientY: 210 + dy,
    }));
    const tap = () => row.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
    const previewed = async (label: string) => {
        const deadline = performance.now() + 2500;
        while (!background() && performance.now() < deadline) await wait(40);
        check(row.hasAttribute('data-selected') && !!background(), label);
    };
    check(!!row, 'Open Games with the installed preview fixture');
    choose.focus();
    send('pointermove', 0, 'mouse');
    await previewed('Mouse hover shows the game background');
    choose.focus();
    await wait(40);
    send('pointerdown');
    send('pointermove', 50);
    await wait(650);
    check(!row.hasAttribute('data-selected') && !background(), 'A scroll cancels the long press');
    send('pointercancel', 50);
    send('pointerdown');
    await previewed('Holding the game row shows the same background before release');
    send('pointerup');
    check(!tap() && !launcher.hidden && !!background(), 'Release after preview keeps the menu open');
    send('pointerdown');
    send('pointerup');
    check(tap(), 'A subsequent quick tap still opens the game');
}

export function checkTabViewport() {
    const player = document.getElementById('canvas_container')!;
    const settings = document.getElementById('settings')!;
    document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
    try {
        const slide = settings.getAnimations()[0];
        if (slide) {
            slide.pause();
            slide.currentTime = 16;
        }
        // Model the browser revealing the incoming panel during touch focus.
        settings.scrollIntoView({block: 'nearest', inline: 'nearest'});
        check(player.scrollLeft === 0 && document.getElementById('launcher')!.getBoundingClientRect().left === 0,
            'Revealing Settings mid-transition must not shift the wallpaper or the toolbar');
        if ((navigator as Navigator & {standalone?: boolean}).standalone && innerWidth === screen.width &&
            screen.height > screen.width && matchMedia('(display-mode: standalone)').matches) {
            const bar = document.querySelector<HTMLElement>('.system-bar')!;
            const gap = screen.height - innerHeight;
            if (gap >= 0 && gap <= parseFloat(getComputedStyle(bar).top)) {
                check(Math.abs(player.getBoundingClientRect().bottom - screen.height) < 1,
                    'Home Screen portrait must fill the display through the bottom safe area');
            }
        }
    } finally {
        document.querySelector<HTMLButtonElement>('[aria-controls=games]')!.click();
    }
}

export function checkLauncher() {
    const time = document.querySelector<HTMLTimeElement>('#build-version time')!;
    if (time.hasAttribute('datetime')) check(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(time.textContent!), 'Compact build timestamp');
    const key = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
    const pad = (index: number) => padCommand({buttons: Array.from({length: 16}, (_, i) => ({pressed: i === index})), axes: [0, 0]} as unknown as Gamepad);
    check(pad(10) === 'home' && pad(0) === 'enter' && pad(13) === 'down' && pad(14) === 'left', 'Gamepad navigation');
    check(!!document.querySelector('#games #choose-file[data-selected]'), 'Local files must be selected on startup');
    checkTabSwipe();
    checkTabViewport();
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
    check(!!document.querySelector('.lights')!.getAnimations().length === motion, 'Light motion preference');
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

export async function checkArtwork() {
    const previous = localStorage.getItem(artworkKey);
    const gameplay = localStorage.getItem('jspspemu.textureScaling');
    const image = new Image();
    const input = document.createElement('canvas');
    input.width = 13;
    input.height = 11;
    const draw = input.getContext('2d')!;
    draw.fillStyle = '#e64020';
    for (let y = 0; y < input.height; y++) draw.fillRect(0, y, y + 2, 1);
    image.src = input.toDataURL();
    await image.decode();
    image.width = input.width * 3;
    image.height = input.height * 3;
    document.body.append(image);
    document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
    const select = (i: number) => {
        document.getElementById('show-artwork-filter')!.click();
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[i].click();
    };
    try {
        localStorage.removeItem(artworkKey);
        check(artworkFilter() === 'anime4k', 'Anime4K by default');
        const controller = new AbortController();
        const outputs: Uint8ClampedArray[] = [];
        for (const [i, name] of ['anime4k', 'xbrz', 'original'].entries()) {
            select(i);
            check(artworkFilter() === name && localStorage.getItem(artworkKey) === name, 'Save ' + name);
            check(localStorage.getItem('jspspemu.textureScaling') === gameplay, 'Keep the gameplay filter independent');
            const cache = new ArtworkCache(artworkFilter());
            const scaled = await cache.scale(image, controller.signal);
            if (name === 'original' || !navigator.gpu) {
                check(!scaled, 'Retain the original PNG');
                continue;
            }
            if (!scaled || scaled.width !== 52 || scaled.height !== 44) throw new Error('Expected 4x ' + name);
            check(scaled === await cache.scale(image, controller.signal), 'Reuse the selected preview');
            const cancelled = new AbortController();
            cancelled.abort();
            check(!await cache.scale(image, cancelled.signal), 'Ignore a cancelled preview');
            const row = document.createElement('canvas').getContext('2d')!;
            row.drawImage(scaled, 0, 0);
            const pixels = row.getImageData(0, 20, scaled.width, 1).data;
            check(pixels[0] > 200 && pixels[3] === 255, 'Preserve opaque color');
            check(pixels[pixels.length - 1] === 0, 'Preserve transparent pixels');
            outputs.push(pixels);
        }
        if (outputs.length === 2) check(outputs[0].some((v, i) => v !== outputs[1][i]), 'Distinct edge reconstruction');
    } finally {
        image.remove();
        select(previous === 'original' ? 2 : previous === 'xbrz' ? 1 : 0);
        if (previous === null) localStorage.removeItem(artworkKey);
    }
}

export function checkPresentationKeys() {
    const press = (key: string, extra: KeyboardEventInit = {}) => !document.body.dispatchEvent(
        new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...extra}));
    const fxaa = document.getElementById('toggle-fxaa')!;
    const upscaler = document.querySelector<HTMLSelectElement>('#presentation-upscaler')!;
    const modes = ['off', 'fsr', 'anime4k', 'xbrz'];
    const originalFxaa = fxaa.getAttribute('aria-pressed');
    const originalUpscaler = upscaler.value;
    const readScale = () => document.getElementById('scale-value')!.textContent;
    const originalScale = readScale();
    const choose = (index: number) => {
        document.getElementById('show-upscaler')!.click();
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[index].click();
    };
    const chooseScale = (scale: string) => {
        document.getElementById('show-scale')!.click();
        Array.from(document.querySelectorAll<HTMLButtonElement>('#choice-buttons button'))
            .find(button => button.textContent === scale)!.click();
    };
    try {
        check(!press('F7'), 'Leave F7 to the browser');
        check(!press('F6', {ctrlKey: true}) && !press('F8', {ctrlKey: true}) && !press('F9', {ctrlKey: true}), 'Ignore modifiers');
        for (const [index, mode] of modes.entries()) {
            choose(index);
            check(upscaler.value === mode, 'Select ' + mode);
            check(localStorage.getItem('jspspemu.fsr') === (mode === 'fsr' ? 'on' : 'off'), 'Persist FSR');
            check(localStorage.getItem('jspspemu.anime4k') === (mode === 'anime4k' ? 'on' : 'off'), 'Persist Anime4K');
            check(localStorage.getItem('jspspemu.presentationXbrz') === (mode === 'xbrz' ? 'on' : 'off'), 'Persist xBRZ');
        }
        check(press('F8') && fxaa.getAttribute('aria-pressed') !== originalFxaa, 'Toggle FXAA');
        check(upscaler.value === 'xbrz', 'Keep the selected upscaler when toggling FXAA');
        const fxaaEnabled = fxaa.getAttribute('aria-pressed');
        press('F8', {repeat: true});
        check(fxaa.getAttribute('aria-pressed') === fxaaEnabled, 'Ignore F8 repeats');
        chooseScale('1×');
        for (const scale of ['2×', '4×', '1×']) {
            check(press('F6'), 'Handle F6');
            check(readScale() === scale, 'Select ' + scale);
            press('F6', {repeat: true});
            check(readScale() === scale, 'Ignore F6 repeats');
            check(upscaler.value === 'xbrz' && fxaa.getAttribute('aria-pressed') === fxaaEnabled, 'Keep the presentation filters');
        }
        chooseScale('3×');
        check(press('F6') && readScale() === '4×', 'Advance from a manually selected 3×');
        check(press('F9') && String(upscaler.value) === 'fsr', 'F9 selects FSR');
        press('F9', {repeat: true});
        check(String(upscaler.value) === 'fsr', 'Ignore F9 repeats');
        check(press('F9') && String(upscaler.value) === 'off', 'F9 turns FSR off');
    } finally {
        if (fxaa.getAttribute('aria-pressed') !== originalFxaa) fxaa.click();
        choose(modes.indexOf(originalUpscaler));
        if (originalScale && readScale() !== originalScale) chooseScale(originalScale);
    }
}

export function checkFrameGenerationKey() {
    const button = document.getElementById('toggle-interpolation')!;
    const key = 'jspspemu.interpolation';
    const press = (extra: KeyboardEventInit = {}, target: HTMLElement = document.body) =>
        !target.dispatchEvent(new KeyboardEvent('keydown', {key: 'F4', bubbles: true, cancelable: true, ...extra}));
    const enabled = () => button.getAttribute('aria-pressed') === 'true';
    const initial = enabled();
    const previous = localStorage.getItem(key);
    const input = document.createElement('input');
    document.body.append(input);
    try {
        check(!press({altKey: true}) && !press({}, input), 'Leave modified F4 and text entry alone');
        check(press() && enabled() !== initial, 'Toggle 2× frame generation with F4');
        check(localStorage.getItem(key) === (initial ? 'off' : 'on'), 'Persist frame generation');
        check(press({repeat: true}) && enabled() !== initial, 'Ignore F4 repeats');
        check(press() && enabled() === initial, 'Toggle frame generation back');
    } finally {
        input.remove();
        if (enabled() !== initial) button.click();
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
    }
}

export function checkGraphicsProfileKey() {
    const press = (extra: KeyboardEventInit = {}, target: HTMLElement = document.body) => !target.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'F10', bubbles: true, cancelable: true, ...extra}));
    const setting = (key: string) => localStorage.getItem('jspspemu.' + key);
    const upscaler = document.querySelector<HTMLSelectElement>('#presentation-upscaler')!;
    check(!press({altKey: true}), 'Leave modified F10 alone');
    const input = document.createElement('input');
    document.body.append(input);
    try { check(!press({}, input), 'Leave text entry alone'); }
    finally { input.remove(); }
    document.getElementById('show-upscaler')!.click();
    document.querySelector<HTMLButtonElement>('#choice-buttons button')!.click();
    for (const [scale, mode, label] of [['1', 'anime4k', 'Anime4K'], ['1', 'xbrz', 'xBRZ'], ['4', 'fsr', 'FXAA + FSR 1'],
                                      ['1', 'anime4k', 'Anime4K']]) {
        check(press(), 'Handle F10');
        check(setting('renderScale') === scale && upscaler.value === mode, 'Apply the next profile');
        const fxaa = mode === 'fsr' ? 'on' : 'off';
        check(setting('fxaa') === fxaa && setting('fsr') === fxaa, 'Apply the matching presentation filters');
        check(document.getElementById('scale-value')!.textContent === scale + '×', 'Update render scale in settings');
        check(document.getElementById('graphics-profile-value')!.textContent === scale + '× + ' + label, 'Show the active profile');
        press({repeat: true});
        check(setting('renderScale') === scale && upscaler.value === mode, 'Ignore repeats');
    }
}

export function checkAutomaticRendering() {
    const key = 'jspspemu.renderScale';
    const oldMode = localStorage.getItem(key);
    const oldFsr = localStorage.getItem('jspspemu.fsr');
    const oldFxaa = localStorage.getItem('jspspemu.fxaa');
    const scale = document.querySelector<HTMLSelectElement>('#render-scale')!;
    const upscaler = document.querySelector<HTMLSelectElement>('#presentation-upscaler')!;
    const fxaa = document.querySelector<HTMLButtonElement>('#toggle-fxaa')!;
    const selectScale = (value: string) => {
        document.querySelector<HTMLButtonElement>('#show-scale')!.click();
        const index = Array.from(scale.options).findIndex(option => option.value === value);
        document.querySelectorAll<HTMLButtonElement>('#choice-buttons button')[index].click();
    };
    document.querySelector<HTMLButtonElement>('[aria-controls=settings]')!.click();
    try {
        selectScale('auto');
        check(localStorage.getItem(key) === 'auto', 'Persist automatic rendering');
        check(upscaler.value === 'fsr' && upscaler.disabled, 'Start at FSR and manage the upscaler');
        check(fxaa.disabled && fxaa.getAttribute('aria-pressed') === 'true', 'Manage FXAA');
        check(document.getElementById('scale-value')!.textContent!.includes('4×'), 'Start at 4×');
        check(localStorage.getItem('jspspemu.fsr') === oldFsr && localStorage.getItem('jspspemu.fxaa') === oldFxaa,
            'Keep manual filter preferences');
        selectScale('2');
        check(localStorage.getItem(key) === '2', 'Return to manual rendering');
        check(!fxaa.disabled && !upscaler.disabled, 'Restore manual filter controls');
        check(document.getElementById('scale-value')!.textContent === '2×', 'Apply the manual scale');
    } finally {
        selectScale(oldMode === 'auto' ? oldMode : /^[1234]$/.test(oldMode ?? '') ? oldMode! : '4');
        if (oldMode === null) localStorage.removeItem(key);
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
        const start = root.querySelector('[data-psp-button=start]')!;
        const contact = () => new Event('touchstart', {bubbles: true, cancelable: true});
        check(!start.dispatchEvent(contact()), 'Block native selection gestures on the virtual pad');
        check(document.getElementById('game-url')!.dispatchEvent(contact()), 'Keep native touch gestures in text fields');
        for (const type of ['selectstart', 'contextmenu']) {
            const event = () => new Event(type, {bubbles: true, cancelable: true});
            check(!start.dispatchEvent(event()), 'Holding Start must not trigger ' + type);
            check(document.getElementById('game-url')!.dispatchEvent(event()), 'Keep text editing available');
        }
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
        const base = root.querySelector<HTMLElement>(stick)!;
        const width = base.getBoundingClientRect().width;
        const radius = (width - base.querySelector('span')!.offsetWidth) / 2;
        for (const x of [-1, 1]) for (const y of [-1, 1]) {
            const edge = radius / (Math.SQRT2 * width);
            send('pointermove', 4, stick, .5 + x * edge, .5 + y * edge);
            check(touch.data.x === x && touch.data.y === y, 'Full throw must reach both PSP axis limits');
            const offset = (axis: string) => parseFloat(base.style.getPropertyValue('--stick-' + axis));
            check(Math.abs(Math.hypot(offset('x'), offset('y')) - radius) < .01, 'Thumb stays on the circular rim');
        }
        send('pointermove', 4, stick, .5 + radius / width * .4, .5 + radius / width * .3);
        check(Math.abs(touch.data.x - .5) < .005 && Math.abs(touch.data.y - .375) < .005, 'Half throw keeps direction and walking speed');
        send('pointermove', 4, stick, .5, .5);
        check(touch.data.lx === 128 && touch.data.ly === 128, 'Neutral while held');
        send('pointermove', 2, pad, .18, .5);
        send('pointerup', 3, cross);
        check(sample() === Button.left, 'Slide without lifting, release independent action');
        send('pointercancel', 2, pad);
        send('pointermove', 4, stick, .1, .9);
        send('lostpointercapture', 4, stick);
        check(sample() === 0 && touch.data.lx === 128 && touch.data.ly === 128, 'Cancelled inputs must return to neutral');
    } finally {
        touch.unregister();
        check(root.dispatchEvent(new Event('touchstart', {bubbles: true, cancelable: true})), 'Remove pad gesture handling on stop');
        home.hidden = false;
        root.hidden = true;
        player.classList.remove('has-touch-controls');
    }
}
