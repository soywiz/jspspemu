import {gamepadButtonPressed, inputActions, inputActionNames, inputBindings, inputBindingsKey,
    physicalKey, validBinding, type InputAction, type InputDevice} from '../html5/input_bindings';
import {t} from './locale';

const padLabels = ['A / ✕', 'B / ○', 'X / □', 'Y / △', 'L1', 'R1', 'L2', 'R2', 'Select', 'Start',
    'L3', 'R3', '↑', '↓', '←', '→', 'Home'];
const keyLabels: Record<string, string> = {Space: 'Espacio', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→'};

function actionLabel(action: InputAction) {
    const definition = inputActions[action];
    return t(definition.label) + ('direction' in definition ? ' ' + definition.direction : '');
}

export function bindingLabel(device: InputDevice, binding: string | null) {
    if (!binding) return t('Sin asignar');
    if (device === 'keyboard') return t(keyLabels[binding] ?? binding.replace(/^(Key|Digit)(?=.$)/, ''));
    const [kind, index, direction] = binding.split(':');
    if (kind === 'button') return padLabels[+index] ?? t('Botón') + ' ' + (+index + 1);
    if (index === '0') return t('Stick izquierdo') + (direction === '+' ? ' →' : ' ←');
    if (index === '1') return t('Stick izquierdo') + (direction === '+' ? ' ↓' : ' ↑');
    if (index === '2') return t('Stick derecho') + (direction === '+' ? ' →' : ' ←');
    if (index === '3') return t('Stick derecho') + (direction === '+' ? ' ↓' : ' ↑');
    return t('Eje') + ' ' + (+index + 1) + ' ' + direction;
}

export function setupInputEditor(dialog: HTMLDialogElement, changed: () => void) {
    const region = dialog.querySelector<HTMLElement>('#binding-capture')!;
    const prompt = dialog.querySelector<HTMLElement>('#binding-prompt')!;
    const clear = dialog.querySelector<HTMLButtonElement>('#binding-clear')!;
    const cancel = dialog.querySelector<HTMLButtonElement>('#binding-cancel')!;
    const rows = dialog.querySelector<HTMLTableSectionElement>('#binding-rows')!;
    const reset = dialog.querySelector<HTMLButtonElement>('#binding-reset')!;
    const captions: {label: HTMLTableCellElement; action: InputAction; buttons: Record<InputDevice, HTMLButtonElement>}[] = [];
    let active: {action: InputAction; device: InputDevice; button: HTMLButtonElement} | undefined;
    let previousPadInputs: Set<string> | undefined;
    let capturedPadInput: string | undefined;

    function render() {
        for (const {label, action, buttons} of captions) {
            label.textContent = actionLabel(action);
            for (const device of ['keyboard', 'gamepad'] as const) {
                const button = buttons[device];
                button.textContent = bindingLabel(device, inputBindings.get(device, action));
                button.setAttribute('aria-label', [label.textContent, t(device === 'keyboard' ? 'Teclado' : 'Mando'), button.textContent].join(' · '));
                button.setAttribute('aria-pressed', String(active?.button === button));
            }
        }
    }

    function finish(binding?: string | null) {
        if (!active) return;
        const {action, device, button} = active;
        if (binding !== undefined && !inputBindings.assign(device, action, binding)) return;
        if (binding !== undefined) {
            localStorage.setItem(inputBindingsKey, inputBindings.serialize());
            changed();
        }
        active = undefined;
        previousPadInputs = undefined;
        region.hidden = true;
        render();
        if (dialog.open) button.focus({preventScroll: true});
    }

    function begin(action: InputAction, device: InputDevice, button: HTMLButtonElement) {
        active = {action, device, button};
        previousPadInputs = undefined;
        region.hidden = false;
        prompt.textContent = actionLabel(action) + ' · ' +
            t(device === 'keyboard' ? 'Pulsa una tecla.' : 'Pulsa un botón o mueve un stick.');
        render();
        prompt.focus();
    }

    for (const action of inputActionNames) {
        const row = rows.insertRow();
        const label = document.createElement('th');
        label.scope = 'row';
        row.append(label);
        const button = (device: InputDevice) => {
            const control = document.createElement('button');
            control.type = 'button';
            control.className = 'button secondary';
            control.dataset.action = action;
            control.dataset.device = device;
            control.onclick = () => begin(action, device, control);
            row.insertCell().append(control);
            return control;
        };
        captions.push({label, action, buttons: {keyboard: button('keyboard'), gamepad: button('gamepad')}});
    }
    render();
    clear.onclick = () => finish(null);
    cancel.onclick = () => finish();
    reset.onclick = () => {
        finish();
        inputBindings.restore(null);
        localStorage.removeItem(inputBindingsKey);
        changed();
        render();
    };
    window.addEventListener('keydown', event => {
        if (!dialog.open || !active || event.key === 'Tab') return;
        if ((event.target === clear || event.target === cancel) && (event.key === 'Enter' || event.key === ' ')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') finish();
        else if (active.device === 'keyboard' && !event.repeat && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            const key = physicalKey(event);
            if (validBinding('keyboard', key)) finish(key);
            else prompt.textContent = t('Esa tecla está reservada. Pulsa otra.');
        }
    }, true);
    dialog.addEventListener('close', () => finish());
    window.addEventListener('launcher-language', render);

    return {
        pollGamepad(pad?: Gamepad) {
            if (!active && !capturedPadInput) return false;
            const pressed = new Set<string>();
            pad?.buttons.forEach((_, index) => { if (gamepadButtonPressed(pad, index)) pressed.add('button:' + index); });
            pad?.axes.forEach((value, index) => { if (Math.abs(value) > .65) pressed.add('axis:' + index + ':' + (value > 0 ? '+' : '-')); });
            if (capturedPadInput) {
                if (!pressed.has(capturedPadInput)) capturedPadInput = undefined;
                return true;
            }
            if (active?.device === 'gamepad' && previousPadInputs && document.hasFocus()) {
                for (const binding of pressed) {
                    if (previousPadInputs.has(binding) || !validBinding('gamepad', binding)) continue;
                    capturedPadInput = binding;
                    finish(binding);
                    return true;
                }
            }
            previousPadInputs = pressed;
            return true;
        },
    };
}
