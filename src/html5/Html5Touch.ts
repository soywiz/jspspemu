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
    private stick: HTMLElement;
    private thumb: HTMLElement;
    private stickPointer?: number;

    constructor(private root: HTMLElement) {
        super();
        this.stick = root.querySelector('[data-psp-stick]')!;
        this.thumb = this.stick.querySelector('span')!;
    }

    register() {
        this.root.addEventListener('pointerdown', this.press);
        this.root.addEventListener('pointermove', this.moveStick);
        this.root.addEventListener('pointerup', this.release);
        this.root.addEventListener('pointercancel', this.release);
        this.root.addEventListener('lostpointercapture', this.release);
        window.addEventListener('blur', this.clear);
    }

    unregister() {
        this.root.removeEventListener('pointerdown', this.press);
        this.root.removeEventListener('pointermove', this.moveStick);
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
        if (this.stickPointer !== undefined) this.resetStick();
    };

    private press = (event: PointerEvent) => {
        if (event.button !== 0) return;
        if (this.stick.contains(event.target as Node)) {
            if (this.stickPointer !== undefined) return;
            event.preventDefault();
            this.stick.setPointerCapture(event.pointerId);
            this.stickPointer = event.pointerId;
            this.moveStick(event);
            return;
        }
        const button = (event.target as Element).closest<HTMLButtonElement>('[data-psp-button]');
        if (!button) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        this.pointers.set(event.pointerId, button);
        button.setAttribute('data-pressed', '');
        this.updateButtons();
    };

    private release = (event: PointerEvent) => {
        if (event.pointerId === this.stickPointer) this.resetStick();
        const button = this.pointers.get(event.pointerId);
        if (!button) return;
        this.pointers.delete(event.pointerId);
        if (![...this.pointers.values()].includes(button)) button.removeAttribute('data-pressed');
        this.updateButtons();
    };

    private moveStick = (event: PointerEvent) => {
        if (event.pointerId !== this.stickPointer) return;
        const bounds = this.stick.getBoundingClientRect();
        const radius = (bounds.width - this.thumb.offsetWidth) / 2;
        if (radius <= 0) return;
        const dx = event.clientX - (bounds.left + bounds.width / 2);
        const dy = event.clientY - (bounds.top + bounds.height / 2);
        const distance = Math.max(radius, Math.hypot(dx, dy));
        this.data.x = dx / distance;
        this.data.y = dy / distance;
        this.stick.style.setProperty('--stick-x', `${this.data.x * radius}px`);
        this.stick.style.setProperty('--stick-y', `${this.data.y * radius}px`);
    };

    private resetStick() {
        const pointer = this.stickPointer!;
        this.stickPointer = undefined;
        if (this.stick.hasPointerCapture(pointer)) this.stick.releasePointerCapture(pointer);
        this.data.x = this.data.y = 0;
        this.stick.style.removeProperty('--stick-x');
        this.stick.style.removeProperty('--stick-y');
    }

    private updateButtons() {
        this.data.buttons = PspCtrlButtons.none;
        for (const button of this.pointers.values()) {
            this.data.buttons |= buttons[button.dataset.pspButton as keyof typeof buttons];
        }
    }
}
