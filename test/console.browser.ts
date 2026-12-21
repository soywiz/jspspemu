// Bundle this file for the browser with --global-name=ConsoleTest. Run on a fresh
// launcher page without a running game so there is just one touch contributor.
import '../src/emu/global';
import {PspCtrlButtons as Button} from '../src/core/controller';
import {Html5Touch} from '../src/html5/Html5Touch';
import {padCommand} from '../src/ui/console_menu';

function check(value: boolean, message: string) {
    if (!value) throw new Error(message);
}

export function checkLauncher() {
    const key = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
    const pad = (index: number) => padCommand({buttons: Array.from({length: 16}, (_, i) => ({pressed: i === index})), axes: [0, 0]} as unknown as Gamepad);
    check(pad(10) === 'home' && pad(0) === 'enter' && pad(13) === 'down' && pad(14) === 'left', 'Gamepad navigation');
    check(!!document.querySelector('#games #choose-file[data-selected]'), 'Local files must be selected on startup');
    key('ArrowDown');
    check(!!document.querySelector('#install-game[data-selected]'), 'Install is the second action');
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
