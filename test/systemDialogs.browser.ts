// Bundle with esbuild (global name DialogTest) and load on the player page.
// Run DialogTest.checkDialogs() with normal and reduced motion.
import '../src/emu/global';
import {SystemDialogs} from '../src/ui/emulator_ui';
import {PspDateFormat} from '../src/hle/config';
import {PspLanguages} from '../src/hle/structs';

const dialog = document.querySelector<HTMLDialogElement>('#psp-system-dialog')!;
const screen = document.querySelector<HTMLElement>('#player-screen')!;
const dialogs = new SystemDialogs(dialog, screen, () => {});

export function picker(icons: Uint8Array[] = []) {
    const entries = ['El bosque', 'La aldea', 'El castillo', 'El puerto', 'La torre'].map((name, i) => ({
        title: 'Tales of Phantasia', saveTitle: name, name: String(i), detail: 'Nivel ' + (i + 1),
        size: 131072, modified: new Date(2026, 11, 20, 12, 15 + i).getTime(), broken: false, icon: icons[i % icons.length],
    }));
    return dialogs.show('', {language: PspLanguages.SPANISH, savedata: {
        entries, phase: 'list', selected: 1, dateFormat: PspDateFormat.DDMMYYYY, use12HourClock: false,
    }});
}

export async function checkDialogs() {
    const motion = matchMedia('(prefers-reduced-motion: no-preference)').matches;
    const press = (key: string) => dialog.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}));
    const check = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
    const selection = picker();
    const hints = () => Array.from(dialog.querySelectorAll('.psp-dialog-controls use'), use => use.getAttribute('href')).join();
    try {
        check(hints() === '#psp-cross,#psp-circle', 'Show cross for confirm and circle for cancel');
        const buttons = dialog.querySelectorAll<HTMLButtonElement>('.psp-save-icons button');
        const center = buttons[1].getBoundingClientRect().top;
        const below = buttons[2].getBoundingClientRect().top;
        press('ArrowDown');
        check(document.activeElement === buttons[2], 'Selection must change immediately');
        const slide = buttons[2].getAnimations().find(a => a instanceof CSSTransition && a.transitionProperty === 'transform');
        check(!!slide === motion, 'Thumbnail motion must follow the browser preference');
        if (slide) {
            slide.pause();
            slide.currentTime = Number(slide.effect!.getTiming().duration) / 3;
            const mid = buttons[2].getBoundingClientRect().top;
            check(center < mid && mid < below, 'The next thumbnail must slide through an intermediate position');
        }
        press('ArrowUp');
        press('ArrowUp');
        press('ArrowUp');
        check(document.activeElement === buttons[0], 'Rapid reversal must stop on the first slot');
        press('Enter');
        check(await selection === '0', 'Confirm must use the current selection during a transition');
        const question = dialogs.show('Continue?', {yesNo: true, defaultNo: true});
        check((dialog.getAnimations({subtree: true}).length > 0) === motion, 'Confirmation motion must follow the preference');
        press('ArrowLeft');
        press('Enter');
        check(await question === true && !dialog.open, 'A queued dialog must allow immediate confirmation');
        const swapped = dialogs.show('Continue?', {yesNo: true, swapButtons: true});
        check(hints() === '#psp-circle,#psp-cross', 'Swap the symbols with the PSP confirm button');
        press('d');
        check(await swapped === true, 'Circle should confirm the swapped dialog');
    } finally {
        dialogs.dismissAll();
    }
}
