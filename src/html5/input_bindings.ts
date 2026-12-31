import {PspCtrlButtons as Button} from '../core/controller';

export const inputActions = {
    up: {label: 'Cruceta', direction: '↑', button: Button.up, keyboard: 'ArrowUp', gamepad: 'button:12'},
    down: {label: 'Cruceta', direction: '↓', button: Button.down, keyboard: 'ArrowDown', gamepad: 'button:13'},
    left: {label: 'Cruceta', direction: '←', button: Button.left, keyboard: 'ArrowLeft', gamepad: 'button:14'},
    right: {label: 'Cruceta', direction: '→', button: Button.right, keyboard: 'ArrowRight', gamepad: 'button:15'},
    analogUp: {label: 'Stick analógico', direction: '↑', keyboard: 'KeyI', gamepad: 'axis:1:-'},
    analogDown: {label: 'Stick analógico', direction: '↓', keyboard: 'KeyK', gamepad: 'axis:1:+'},
    analogLeft: {label: 'Stick analógico', direction: '←', keyboard: 'KeyJ', gamepad: 'axis:0:-'},
    analogRight: {label: 'Stick analógico', direction: '→', keyboard: 'KeyL', gamepad: 'axis:0:+'},
    cross: {label: '✕', button: Button.cross, keyboard: 'KeyS', gamepad: 'button:0'},
    circle: {label: '○', button: Button.circle, keyboard: 'KeyD', gamepad: 'button:1'},
    square: {label: '□', button: Button.square, keyboard: 'KeyA', gamepad: 'button:2'},
    triangle: {label: '△', button: Button.triangle, keyboard: 'KeyW', gamepad: 'button:3'},
    leftTrigger: {label: 'L', button: Button.leftTrigger, keyboard: 'KeyQ', gamepad: 'button:4'},
    rightTrigger: {label: 'R', button: Button.rightTrigger, keyboard: 'KeyE', gamepad: 'button:5'},
    select: {label: 'Select', button: Button.select, keyboard: 'Space', gamepad: 'button:8'},
    start: {label: 'Start', button: Button.start, keyboard: 'Enter', gamepad: 'button:9'},
    volumeUp: {label: 'Subir volumen', button: Button.volumeUp, keyboard: null, gamepad: 'button:6'},
    volumeDown: {label: 'Bajar volumen', button: Button.volumeDown, keyboard: null, gamepad: 'button:7'},
    note: {label: 'Nota musical', button: Button.note, keyboard: null, gamepad: 'button:11'},
    home: {label: 'Menú', button: Button.home, keyboard: null, gamepad: 'button:10'},
    quickSave: {label: 'Guardar estado rápido', keyboard: 'F2', gamepad: null},
    quickLoad: {label: 'Cargar estado rápido', keyboard: 'F3', gamepad: null},
} as const;

export type InputAction = keyof typeof inputActions;
export type InputDevice = 'keyboard' | 'gamepad';
export const inputActionNames = Object.keys(inputActions) as InputAction[];
export const inputBindingsKey = 'jspspemu.inputBindings';
const reservedKeys = new Set(['Escape', 'Tab', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
    'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'F4', 'F6', 'F8', 'F9', 'F10']);
const axisBinding = /^axis:(\d{1,2}):([+-])$/;
const buttonBinding = /^button:(\d{1,2})$/;

export function validBinding(device: InputDevice, binding: unknown): binding is string {
    if (typeof binding !== 'string') return false;
    if (device === 'gamepad') return axisBinding.test(binding) || buttonBinding.test(binding);
    return /^[A-Z][A-Za-z0-9]{0,30}$/.test(binding) && binding !== 'Unidentified' && !reservedKeys.has(binding);
}

export function physicalKey(event: KeyboardEvent) {
    if (event.code) return event.code;
    const key = event.key;
    if (/^[a-z]$/i.test(key)) return 'Key' + key.toUpperCase();
    if (/^\d$/.test(key)) return 'Digit' + key;
    return key === ' ' ? 'Space' : key;
}

type Assignments = Record<InputDevice, Record<InputAction, string | null>>;
function defaults(device: InputDevice) {
    return Object.fromEntries(inputActionNames.map(action => [action, inputActions[action][device]])) as Assignments[InputDevice];
}

export class InputBindings {
    private assignments: Assignments = {keyboard: defaults('keyboard'), gamepad: defaults('gamepad')};
    private keys = new Map<string, InputAction>();
    readonly gamepadInputs = new Map<InputAction, (pad: Gamepad) => number>();

    constructor() { this.refresh(); }

    get(device: InputDevice, action: InputAction) { return this.assignments[device][action]; }
    keyboardAction(code: string) { return this.keys.get(code); }

    assign(device: InputDevice, action: InputAction, binding: string | null) {
        if (binding !== null && !validBinding(device, binding)) return false;
        const bindings = this.assignments[device];
        const previous = bindings[action];
        if (previous === binding) return true;
        const conflict = binding && inputActionNames.find(other => bindings[other] === binding);
        if (conflict) bindings[conflict] = previous;
        bindings[action] = binding;
        this.refresh();
        return true;
    }

    restore(serialized: string | null) {
        this.assignments = {keyboard: defaults('keyboard'), gamepad: defaults('gamepad')};
        let saved: Partial<Assignments> | null = null;
        try { saved = JSON.parse(serialized ?? 'null'); } catch { /* Start with the defaults. */ }
        for (const device of ['keyboard', 'gamepad'] as const) {
            for (const action of inputActionNames) {
                const binding = saved?.[device]?.[action];
                if (binding === null || validBinding(device, binding)) this.assign(device, action, binding);
            }
        }
        this.refresh();
    }

    serialize() { return JSON.stringify(this.assignments); }

    private refresh() {
        this.keys.clear();
        this.gamepadInputs.clear();
        for (const action of inputActionNames) {
            const key = this.get('keyboard', action);
            if (key) this.keys.set(key, action);
            const pad = this.get('gamepad', action);
            if (!pad) continue;
            const axis = axisBinding.exec(pad);
            if (axis) {
                const index = Number(axis[1]), sign = axis[2] === '+' ? 1 : -1;
                this.gamepadInputs.set(action, gamepad => Math.max(0, sign * (gamepad.axes[index] || 0)));
            } else {
                const index = Number(buttonBinding.exec(pad)![1]);
                this.gamepadInputs.set(action, gamepad => Number(gamepadButtonPressed(gamepad, index)));
            }
        }
    }
}

export function gamepadButtonPressed(pad: Gamepad, index: number) {
    const button: GamepadButton | number | undefined = pad.buttons[index];
    return typeof button === 'number' ? button !== 0 : !!button?.pressed;
}

export function pspButton(action: InputAction) {
    const binding = inputActions[action];
    return 'button' in binding ? binding.button : Button.none;
}

export const inputBindings = new InputBindings();
