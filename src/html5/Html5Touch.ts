import { PspControllerContributor, PspCtrlButtons } from '../core/controller';

const buttons = {
    up: PspCtrlButtons.up, down: PspCtrlButtons.down,
    left: PspCtrlButtons.left, right: PspCtrlButtons.right,
    triangle: PspCtrlButtons.triangle, square: PspCtrlButtons.square,
    cross: PspCtrlButtons.cross, circle: PspCtrlButtons.circle,
    leftTrigger: PspCtrlButtons.leftTrigger, rightTrigger: PspCtrlButtons.rightTrigger,
    select: PspCtrlButtons.select, start: PspCtrlButtons.start,
};

export class Html5Touch extends PspControllerContributor {
    private pointers = new Map<number, HTMLButtonElement>();

    constructor(private root: HTMLElement) {
        super();
    }

    register() {
        this.root.addEventListener('pointerdown', this.press);
        this.root.addEventListener('pointerup', this.release);
        this.root.addEventListener('pointercancel', this.release);
        this.root.addEventListener('lostpointercapture', this.release);
        window.addEventListener('blur', this.clear);
    }

    unregister() {
        this.root.removeEventListener('pointerdown', this.press);
        this.root.removeEventListener('pointerup', this.release);
        this.root.removeEventListener('pointercancel', this.release);
        this.root.removeEventListener('lostpointercapture', this.release);
        window.removeEventListener('blur', this.clear);
        this.clear();
    }

    clear = () => {
        const pressed = Array.from(this.pointers.values());
        this.pointers.clear();
        for (const button of pressed) button.removeAttribute('data-pressed');
        this.data.buttons = PspCtrlButtons.none;
    };

    private press = (event: PointerEvent) => {
        const button = (event.target as Element).closest<HTMLButtonElement>('[data-psp-button]');
        if (!button || event.button !== 0) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        this.pointers.set(event.pointerId, button);
        button.setAttribute('data-pressed', '');
        this.updateButtons();
    };

    private release = (event: PointerEvent) => {
        const button = this.pointers.get(event.pointerId);
        if (!button) return;
        this.pointers.delete(event.pointerId);
        if (![...this.pointers.values()].includes(button)) button.removeAttribute('data-pressed');
        this.updateButtons();
    };

    private updateButtons() {
        this.data.buttons = PspCtrlButtons.none;
        for (const button of this.pointers.values()) {
            this.data.buttons |= buttons[button.dataset.pspButton as keyof typeof buttons];
        }
    }
}
