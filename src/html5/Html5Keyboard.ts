import {PspControllerContributor, PspCtrlButtons} from '../core/controller';
import {MathUtils} from '../global/math';
import {inputBindings, physicalKey, pspButton} from './input_bindings';

export class Html5Keyboard extends PspControllerContributor {
    private readonly pressed = new Set<string>();
    private x = 0;
    private y = 0;

    private keyDown = (event: KeyboardEvent) => {
        if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
        if ((event.target as Element | null)?.closest?.('input, textarea, select, button, a, summary, dialog, [contenteditable]')) return;
        const key = physicalKey(event);
        const action = inputBindings.keyboardAction(key);
        if (!action || action === 'quickSave' || action === 'quickLoad') return;
        event.preventDefault();
        this.pressed.add(key);
    };

    private keyUp = (event: KeyboardEvent) => { this.pressed.delete(physicalKey(event)); };

    private clearKeys = () => {
        this.pressed.clear();
        this.data.reset();
        this.x = this.y = 0;
    };

    register() {
        globalThis.document?.addEventListener('keydown', this.keyDown);
        globalThis.document?.addEventListener('keyup', this.keyUp);
        globalThis.addEventListener?.('blur', this.clearKeys);
    }

    unregister() {
        globalThis.document?.removeEventListener('keydown', this.keyDown);
        globalThis.document?.removeEventListener('keyup', this.keyUp);
        globalThis.removeEventListener?.('blur', this.clearKeys);
        this.clearKeys();
    }

    computeFrame() {
        let left = false, right = false, up = false, down = false;
        this.data.buttons = PspCtrlButtons.none;
        for (const key of this.pressed) {
            const action = inputBindings.keyboardAction(key);
            if (!action) continue;
            this.data.buttons |= pspButton(action);
            if (action === 'analogLeft') left = true;
            else if (action === 'analogRight') right = true;
            else if (action === 'analogUp') up = true;
            else if (action === 'analogDown') down = true;
        }
        this.x = left ? MathUtils.clamp(this.x - .25, -1, 1) : right ? MathUtils.clamp(this.x + .25, -1, 1) : this.x * .3;
        this.y = up ? MathUtils.clamp(this.y - .25, -1, 1) : down ? MathUtils.clamp(this.y + .25, -1, 1) : this.y * .3;
        this.data.x = this.x;
        this.data.y = this.y;
    }
}
