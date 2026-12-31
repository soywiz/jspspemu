import {PspControllerContributor} from '../core/controller';
import {inputBindings, pspButton} from './input_bindings';

export class Html5Gamepad extends PspControllerContributor {
    computeFrame() {
        const pad = globalThis.navigator?.getGamepads?.().find(gamepad => gamepad?.connected);
        this.data.reset();
        if (!pad) return;
        const inputs = inputBindings.gamepadInputs;
        for (const [action, read] of inputs) {
            const button = pspButton(action);
            if (button && read(pad) > .55) this.data.buttons |= button;
        }
        const magnitude = (direction: 'analogLeft' | 'analogRight' | 'analogUp' | 'analogDown') =>
            Math.min(1, (inputs.get(direction)?.(pad) ?? 0) / .6);
        this.data.x = magnitude('analogRight') - magnitude('analogLeft');
        this.data.y = magnitude('analogDown') - magnitude('analogUp');
    }

    register() {}
    unregister() {}
}
