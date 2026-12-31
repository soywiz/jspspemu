import {cue, setupMenuAudio} from './menu_audio';
import {gamepadButtonPressed, inputBindings} from '../html5/input_bindings';

// The menu uses the same standard gamepad mapping as the PSP input contributor.
type Command = 'up' | 'down' | 'left' | 'right' | 'enter' | 'back' | 'home' | 'remove';

export function padCommand(pad: Gamepad): Command | undefined {
    const pressed = (i: number) => pad.buttons[i]?.pressed;
    if (pressed(10)) return 'home';
    if (pressed(1)) return 'back';
    if (pressed(3)) return 'remove';
    if (pressed(0) || pressed(9)) return 'enter';
    if (pressed(12) || pad.axes[1] < -.55) return 'up';
    if (pressed(13) || pad.axes[1] > .55) return 'down';
    if (pressed(14) || pressed(4) || pad.axes[0] < -.55) return 'left';
    if (pressed(15) || pressed(5) || pad.axes[0] > .55) return 'right';
}

const keys = new Map<string, Command>([
    ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
    ['Enter', 'enter'], ['s', 'enter'], ['d', 'back'], ['Escape', 'back'], ['Delete', 'remove'],
]);

export function setupMenu(home: () => void, back: () => void, onGamepadButton?: () => void,
                          observeGamepad?: (pad?: Gamepad) => boolean) {
    // A native dialog reports backdrop hits on the dialog itself, as it
    // does for padding. Wait for click so the tap cannot reach the page below.
    for (const modal of document.querySelectorAll<HTMLDialogElement>('dialog:not(#psp-system-dialog)')) {
        const backButton = modal.querySelector<HTMLButtonElement>('form[method=dialog] button[formnovalidate]') ??
            modal.querySelector<HTMLButtonElement>('form[method=dialog] button:not([type=button])');
        if (!backButton) continue;
        const outside = (event: MouseEvent) => {
            const rect = modal.getBoundingClientRect();
            return event.target === modal && (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom);
        };
        let start: PointerEvent | undefined;
        modal.addEventListener('pointerdown', event => {
            start = event.isPrimary && event.pointerType === 'touch' && outside(event) ? event : undefined;
        });
        modal.addEventListener('pointercancel', () => { start = undefined; });
        modal.addEventListener('click', event => {
            const down = start;
            start = undefined;
            if (down && outside(event) && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 12) {
                backButton.click();
            }
        });
    }

    const launcher = document.getElementById('launcher')!;
    setupMenuAudio(launcher);
    const bar = launcher.querySelector<HTMLElement>('.tabs')!;
    const tabs = Array.from(bar.querySelectorAll('button'));
    const sections = tabs.map(button => document.getElementById(button.getAttribute('aria-controls')!)!);
    const selection = new Map<HTMLElement, HTMLElement>();
    let current = 0;
    const items = (scope: HTMLElement) => Array.from(scope.querySelectorAll<HTMLElement>(
        'button:enabled:not(.remove-game), a[href], select:enabled, input:enabled')).filter(el => el.getClientRects().length);

    function highlight(item: HTMLElement, focus: boolean) {
        const scope = sections[current];
        const previous = selection.get(scope);
        if (previous === item && !focus) return;
        previous?.removeAttribute('data-selected');
        selection.set(scope, item);
        item.setAttribute('data-selected', '');
        if (focus) {
            item.focus({preventScroll: true});
            item.scrollIntoView({block: 'nearest', inline: 'nearest'});
        }
    }

    function select(index: number, focus = true) {
        launcher.style.setProperty('--slide', index < current ? '-38px' : '38px');
        current = (index + tabs.length) % tabs.length;
        bar.style.setProperty('--tab', String(current));
        tabs.forEach((tab, i) => {
            tab.setAttribute('aria-pressed', String(current === i));
            sections[i].hidden = current !== i;
        });
        const section = sections[current];
        const rows = items(section);
        const item = selection.get(section);
        const selected = item && rows.includes(item) ? item : rows.find(row => !(row instanceof HTMLInputElement));
        if (selected) highlight(selected, focus);
    }
    tabs.forEach((tab, i) => {
        tab.onclick = () => {
            if (i !== current) cue();
            select(i);
        };
        sections[i].addEventListener('focusin', e => {
            if (e.target instanceof HTMLElement && !e.target.matches('input, .remove-game')) highlight(e.target, false);
        });
    });
    select(0, false);

    // Leave vertical scrolling to the browser. A second finger or a native
    // gesture cancels the swipe, even when the first contact is still down.
    let swipe: PointerEvent | undefined;
    let swiped = false;
    launcher.addEventListener('pointerdown', event => {
        swiped = false;
        swipe = event.isPrimary && event.pointerType === 'touch' &&
            !(event.target as Element).closest('input, textarea, select, [contenteditable]') ? event : undefined;
    });
    launcher.addEventListener('pointercancel', () => { swipe = undefined; });
    launcher.addEventListener('pointerup', event => {
        const start = swipe;
        swipe = undefined;
        if (!start || start.pointerId !== event.pointerId || launcher.hidden || document.querySelector('dialog:modal')) return;
        const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
        if (Math.abs(dx) < 44 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
        swiped = true;
        command(dx < 0 ? 'right' : 'left');
    });
    // A touch release can still generate a click on the original button.
    launcher.addEventListener('click', event => {
        if (!swiped || !event.detail) return;
        swiped = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    function command(key: Command, gamepad = false) {
        const modal = document.activeElement?.closest<HTMLDialogElement>('dialog:modal') ?? document.querySelector<HTMLDialogElement>('dialog:modal');
        const focus = document.activeElement;
        if (key === 'remove') {
            if (modal || launcher.hidden) return false;
            selection.get(sections[current])?.closest('li')?.querySelector<HTMLButtonElement>('.remove-game')?.click();
            return true;
        }
        if (modal) {
            if (key === 'back' || key === 'home') {
                if (modal.requestClose) modal.requestClose();
                else if (modal.dispatchEvent(new Event('cancel', {cancelable: true}))) modal.close();
                return true;
            }
            if (focus instanceof HTMLSelectElement && (key === 'left' || key === 'right')) {
                const index = focus.selectedIndex + (key === 'left' ? -1 : 1);
                if (focus.options[index] && !focus.options[index].disabled) {
                    focus.selectedIndex = index;
                    focus.dispatchEvent(new Event('change'));
                }
                return true;
            }
            if (key === 'enter') {
                if (focus instanceof HTMLInputElement && focus.form) focus.form.requestSubmit();
                else if (focus instanceof HTMLElement) focus.click();
                return true;
            }
            const list = items(modal);
            const i = list.indexOf(focus as HTMLElement);
            const step = key === 'up' || key === 'left' ? -1 : 1;
            const next = list[(i + step + list.length) % list.length];
            if (next && next !== focus && !launcher.hidden) cue();
            next?.focus();
            return true;
        }
        if (launcher.hidden) {
            if (key !== 'home' && (gamepad || key !== 'back')) return false;
            home();
            return true;
        }
        const scope = sections[current];
        if (key === 'back' || key === 'home') {
            if (current && key !== 'home') select(0);
            else back();
        } else if (key === 'left' || key === 'right') {
            cue();
            select(current + (key === 'left' ? -1 : 1));
        } else if (key === 'enter') {
            (selection.get(scope) ?? items(scope)[0])?.click();
        } else {
            const list = items(scope);
            const i = list.indexOf((focus instanceof HTMLInputElement ? focus : selection.get(scope))!);
            const step = key === 'up' ? -1 : 1;
            const next = list[(i + step + list.length) % list.length];
            if (next && i !== list.indexOf(next)) cue();
            if (next instanceof HTMLInputElement) next.focus();
            else if (next) highlight(next, true);
        }
        return true;
    }

    document.getElementById('select-action')!.onclick = () => command('enter');
    document.getElementById('back-action')!.onclick = () => command('back');
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        const key = keys.get(e.key);
        if (!key || (launcher.hidden && !document.querySelector('dialog:modal') && e.key !== 'Escape')) return;
        const target = e.target as HTMLElement;
        if (target.closest('#psp-system-dialog') && (e.key !== 'Escape' || !launcher.closest('.playing'))) return;
        if (target.closest('input,textarea,select') && e.key !== 'Escape') return;
        if (e.key === 'Enter' && target.closest('a,button')) return;
        if (e.repeat && (key === 'enter' || key === 'back')) { e.preventDefault(); return; }
        if (command(key)) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, true);

    let held: Command | undefined;
    let repeat = 0;
    let padIndex: number | undefined;
    const pressedButtons: boolean[] = [];
    let heldHome = false;
    let homeOpened = false;
    function poll(time: number) {
        const pad = navigator.getGamepads?.().find(p => p?.connected);
        if (onGamepadButton) {
            if (padIndex !== pad?.index) {
                padIndex = pad?.index;
                pressedButtons.length = 0;
            }
            if (pad) {
                let newPress = false;
                for (let i = 0; i < pad.buttons.length; i++) {
                    const pressed = gamepadButtonPressed(pad, i);
                    if (pressed && !pressedButtons[i]) newPress = true;
                    pressedButtons[i] = pressed;
                }
                pressedButtons.length = pad.buttons.length;
                if (newPress && document.hasFocus()) onGamepadButton();
            }
        }
        const blocked = observeGamepad?.(pad ?? undefined);
        const game = pad && launcher.hidden && !document.querySelector('dialog:modal');
        const homePressed = !!pad && (inputBindings.gamepadInputs.get('home')?.(pad) ?? 0) > .55;
        if (!homePressed) homeOpened = false;
        if (game && homePressed && !heldHome && !blocked && document.hasFocus()) {
            homeOpened = command('home', true);
        }
        heldHome = homePressed;
        const key = blocked || game || homeOpened || !pad ? undefined : padCommand(pad);
        if (key && (key !== held || time >= repeat)) {
            if (document.hasFocus()) command(key, true);
            repeat = ['home', 'enter', 'back', 'remove'].includes(key) ? Infinity : time + (key === held ? 105 : 370);
        }
        held = key;
        requestAnimationFrame(poll);
    }
    requestAnimationFrame(poll);
    return { select, highlight };
}
