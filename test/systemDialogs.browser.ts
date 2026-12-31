// Bundle with esbuild (global name DialogTest) and load on the player page.
// Run DialogTest.checkDialogs() with normal and reduced motion.
import '../src/emu/global';
import {SystemDialogs} from '../src/ui/emulator_ui';
import {PspDateFormat} from '../src/hle/config';
import {PspLanguages} from '../src/hle/structs';

const dialog = document.querySelector<HTMLDialogElement>('#psp-system-dialog')!;
const screen = document.querySelector<HTMLElement>('#player-screen')!;
const dialogs = new SystemDialogs(dialog, () => {});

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
        const overlayButton = document.querySelector<HTMLButtonElement>('#home-button')!;
        check(!dialog.matches(':modal'), 'The PSP dialog must leave the player overlay interactive');
        press('ArrowDown');
        check(document.activeElement === buttons[2], 'Selection must change immediately');
        const shine = dialog.getAnimations({subtree: true}).find(animation =>
            animation instanceof CSSAnimation && animation.animationName === 'psp-highlight');
        check(!!shine === motion, 'The slot sheen must follow the browser motion preference');
        if (shine) {
            const opacity = () => Number(getComputedStyle(buttons[2], '::after').opacity);
            shine.pause();
            const duration = Number(shine.effect!.getTiming().duration);
            shine.currentTime = 0;
            check(opacity() === 0, 'The slot sheen must start invisible');
            shine.currentTime = duration * .28;
            check(opacity() > 0, 'The slot sheen must become visible during the sweep');
            shine.currentTime = duration * .85;
            check(opacity() === 0, 'The slot sheen must disappear between sweeps');
        }
        check(screen.contains(dialog), 'The PSP dialog must be part of the game screen');
        const overlayVisible = overlayButton.getClientRects().length > 0;
        if (overlayVisible) {
            const player = overlayButton.closest('.playing')!;
            const wasIdle = player.classList.contains('idle');
            player.classList.add('idle');
            try {
                for (const id of ['home-button', 'show-states', 'quick-save']) {
                    const button = document.getElementById(id)!;
                    check(getComputedStyle(button).pointerEvents === 'auto', `Keep ${id} reachable while a PSP dialog is open`);
                }
                const heading = dialog.querySelector('.psp-save-view header')!;
                check(overlayButton.getBoundingClientRect().bottom <= heading.getBoundingClientRect().top,
                    'Keep the savedata heading clear of the player toolbar');
            } finally {
                player.classList.toggle('idle', wasIdle);
            }
            overlayButton.focus();
            check(document.activeElement === overlayButton, 'The player menu must remain focusable');
        }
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
        const surface = dialog.getAnimations().some(animation =>
            animation instanceof CSSAnimation && animation.animationName === 'psp-surface-in');
        check(surface === motion, 'The dialog surface should animate only when motion is enabled');
        press('ArrowLeft');
        press('Enter');
        check(await question === true && !dialog.open, 'A queued dialog must allow immediate confirmation');
        const swapped = dialogs.show('Continue?', {yesNo: true, swapButtons: true});
        check(hints() === '#psp-circle,#psp-cross', 'Swap the symbols with the PSP confirm button');
        press('d');
        check(await swapped === true, 'Circle should confirm the swapped dialog');

        for (const swapButtons of [false, true]) {
            const waiting = dialogs.show('Waiting for a Game Sharing request', {cancelOnly: true, swapButtons});
            for (const key of [swapButtons ? 'd' : 's', 'Enter', ' ']) {
                press(key);
                check(dialog.open, 'Confirm must leave a cancel-only dialog open');
            }
            press(swapButtons ? 's' : 'd');
            check(await waiting === null && !dialog.open, 'The displayed PSP cancel button must close the dialog');
        }
    } finally {
        dialogs.dismissAll();
    }
}

export async function checkSavedataWheel() {
    const selection = picker();
    const view = dialog.querySelector<HTMLElement>('.psp-save-view')!;
    const detail = view.querySelector<HTMLElement>('.psp-save-detail')!;
    const buttons = view.querySelectorAll<HTMLButtonElement>('.psp-save-icons button');
    const wheel = (options: WheelEventInit, target = view) => target.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true, cancelable: true, ...options,
    }));
    const check = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
    try {
        check(!wheel({deltaY: 120}) && document.activeElement === buttons[2], 'A wheel step must select the next slot');
        wheel({deltaY: -120});
        check(document.activeElement === buttons[1], 'Scrolling up must focus the previous slot');
        wheel({deltaY: 12});
        check(document.activeElement === buttons[1], 'A small trackpad delta must not jump to the next slot');
        wheel({deltaY: 30});
        check(document.activeElement === buttons[2], 'Trackpad deltas must accumulate into one slot');
        wheel({deltaY: -3, deltaMode: WheelEvent.DOM_DELTA_LINE});
        check(document.activeElement === buttons[1], 'Line-mode scrolling must move one slot');
        check(wheel({deltaX: 120, deltaY: 3}) && wheel({deltaY: 120, ctrlKey: true}) && document.activeElement === buttons[1],
            'Horizontal scrolling and pinch zoom must leave the selection alone');
        detail.textContent = 'Long save description.\n'.repeat(32);
        check(detail.scrollHeight > detail.clientHeight && wheel({deltaY: 120}, detail) && document.activeElement === buttons[1],
            'A scrollable save description must keep native scrolling');
        wheel({deltaY: -120});
        wheel({deltaY: -120});
        check(document.activeElement === buttons[0], 'Scrolling past the first slot must keep it selected');
        buttons[0].click();
        check(await selection === '0', 'Confirm must use the slot selected by the wheel');
    } finally {
        dialogs.dismissAll();
    }
}

export function keyboard(type = 8) {
    return dialogs.show('NOMBRE DEL PERFIL', {
        language: PspLanguages.SPANISH,
        input: {value: 'H', maxLength: 12, type, password: false},
    });
}

export async function checkKeyboardLayout() {
    const pending = keyboard();
    try {
        await Promise.all(dialog.getAnimations({subtree: true}).map(animation => animation.finished));
        const bounds = dialog.getBoundingClientRect();
        const keys = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.psp-keys button'));
        const last = keys[9];
        if (last.textContent !== 'J') throw new Error('Expected J in the last column');
        for (const key of keys) {
            const rect = key.getBoundingClientRect();
            if (rect.left < bounds.left || rect.right > bounds.right || document.elementFromPoint(
                rect.left + rect.width / 2, rect.top + rect.height / 2) !== key) {
                throw new Error('Keyboard key is outside the visible dialog: ' + key.textContent);
            }
        }
        const restBackground = getComputedStyle(last).backgroundColor;
        last.focus();
        const focusBackground = getComputedStyle(last).backgroundColor;
        if (document.activeElement !== last || focusBackground === restBackground ||
            last.getAnimations().some(animation => animation instanceof CSSTransition &&
                animation.transitionProperty === 'background-color')) {
            throw new Error('Keyboard focus must update the foreground and background together');
        }
        const input = dialog.querySelector<HTMLInputElement>('.psp-keyboard input')!;
        input.setSelectionRange(1, 1);
        last.click();
        dialog.querySelector<HTMLButtonElement>('[data-answer="yes"]')!.click();
        if (await pending !== 'HJ') throw new Error('The final column must insert its letter');
    } finally {
        dialogs.dismissAll();
    }
}

export function checkKeyboardPageSwitch() {
    void keyboard(13);
    try {
        const key = (label: string) => Array.from(dialog.querySelectorAll<HTMLButtonElement>('.psp-keys button'))
            .find(button => button.textContent === label);
        const input = dialog.querySelector<HTMLInputElement>('.psp-keyboard input')!;
        key('abc')!.focus();
        for (const [firstKey, nextPage] of [['a', '123'], ['1', 'ABC'], ['A', 'abc']]) {
            document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter', bubbles: true, cancelable: true,
            }));
            if (!key(firstKey) || document.activeElement !== key(nextPage)) {
                throw new Error('Keyboard page changes must leave the page switch selected');
            }
        }
        if (input.value !== 'H') throw new Error('Changing the keyboard page must preserve the text');
    } finally {
        dialogs.dismissAll();
    }
}
