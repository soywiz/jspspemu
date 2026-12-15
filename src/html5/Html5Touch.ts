import { PspControllerContributor, PspCtrlButtons } from '../core/controller';
import { isTouchDevice } from '../global/utils';

const buttons = {
    up: PspCtrlButtons.up, down: PspCtrlButtons.down,
    left: PspCtrlButtons.left, right: PspCtrlButtons.right,
    triangle: PspCtrlButtons.triangle, square: PspCtrlButtons.square,
    cross: PspCtrlButtons.cross, circle: PspCtrlButtons.circle,
    leftTrigger: PspCtrlButtons.leftTrigger, rightTrigger: PspCtrlButtons.rightTrigger,
    select: PspCtrlButtons.select, start: PspCtrlButtons.start,
};

type ContactId = number | `touch:${number}`;

export class Html5Touch extends PspControllerContributor {
    private contacts = new Map<ContactId, HTMLButtonElement>();
    private stick: HTMLElement;
    private thumb: HTMLElement;
    private stickContact?: ContactId;

    constructor(private root: HTMLElement) {
        super();
        this.stick = root.querySelector('[data-psp-stick]')!;
        this.thumb = this.stick.querySelector('span')!;
    }

    register() {
        this.root.addEventListener('touchstart', this.pressTouch, { passive: false });
        this.root.addEventListener('touchmove', this.moveTouch);
        this.root.addEventListener('touchend', this.releaseTouch);
        this.root.addEventListener('touchcancel', this.releaseTouch);
        this.root.addEventListener('pointerdown', this.pressPointer);
        this.root.addEventListener('pointermove', this.movePointer);
        this.root.addEventListener('pointerup', this.releasePointer);
        this.root.addEventListener('pointercancel', this.releasePointer);
        this.root.addEventListener('lostpointercapture', this.releasePointer);
        window.addEventListener('blur', this.clear);
    }

    unregister() {
        this.root.removeEventListener('touchstart', this.pressTouch);
        this.root.removeEventListener('touchmove', this.moveTouch);
        this.root.removeEventListener('touchend', this.releaseTouch);
        this.root.removeEventListener('touchcancel', this.releaseTouch);
        this.root.removeEventListener('pointerdown', this.pressPointer);
        this.root.removeEventListener('pointermove', this.movePointer);
        this.root.removeEventListener('pointerup', this.releasePointer);
        this.root.removeEventListener('pointercancel', this.releasePointer);
        this.root.removeEventListener('lostpointercapture', this.releasePointer);
        window.removeEventListener('blur', this.clear);
        this.clear();
    }

    clear = () => {
        for (const button of this.contacts.values()) button.removeAttribute('data-pressed');
        this.contacts.clear();
        this.data.buttons = PspCtrlButtons.none;
        if (this.stickContact !== undefined) this.resetStick();
    };

    private pressTouch = (event: TouchEvent) => {
        for (const touch of Array.from(event.changedTouches)) {
            if (this.press(`touch:${touch.identifier}`, touch.target, touch.clientX, touch.clientY)) {
                event.preventDefault();
            }
        }
    };

    private moveTouch = (event: TouchEvent) => {
        for (const touch of Array.from(event.changedTouches)) {
            this.moveStick(`touch:${touch.identifier}`, touch.clientX, touch.clientY);
        }
    };

    private releaseTouch = (event: TouchEvent) => {
        for (const touch of Array.from(event.changedTouches)) this.release(`touch:${touch.identifier}`);
    };

    private pressPointer = (event: PointerEvent) => {
        // Native touch events keep targeting the original control through touchend and touchcancel.
        if (event.button !== 0 || (event.pointerType === 'touch' && isTouchDevice())) return;
        const control = this.press(event.pointerId, event.target, event.clientX, event.clientY);
        if (control) {
            event.preventDefault();
            control.setPointerCapture(event.pointerId);
        }
    };

    private movePointer = (event: PointerEvent) => this.moveStick(event.pointerId, event.clientX, event.clientY);
    private releasePointer = (event: PointerEvent) => this.release(event.pointerId);

    private press(id: ContactId, target: EventTarget | null, x: number, y: number) {
        if (!(target instanceof Element)) return;
        if (this.stick.contains(target)) {
            if (this.stickContact !== undefined) return;
            this.stickContact = id;
            this.moveStick(id, x, y);
            return this.stick;
        }
        const button = target.closest<HTMLButtonElement>('[data-psp-button]');
        if (!button) return;
        this.contacts.set(id, button);
        button.setAttribute('data-pressed', '');
        this.updateButtons();
        return button;
    }

    private release(id: ContactId) {
        if (id === this.stickContact) this.resetStick();
        const button = this.contacts.get(id);
        if (!button) return;
        this.contacts.delete(id);
        if (![...this.contacts.values()].includes(button)) button.removeAttribute('data-pressed');
        this.updateButtons();
    }

    private moveStick(id: ContactId, x: number, y: number) {
        if (id !== this.stickContact) return;
        const bounds = this.stick.getBoundingClientRect();
        const radius = (bounds.width - this.thumb.offsetWidth) / 2;
        if (radius <= 0) return;
        const dx = x - (bounds.left + bounds.width / 2);
        const dy = y - (bounds.top + bounds.height / 2);
        const distance = Math.max(radius, Math.hypot(dx, dy));
        this.data.x = dx / distance;
        this.data.y = dy / distance;
        this.stick.style.setProperty('--stick-x', `${this.data.x * radius}px`);
        this.stick.style.setProperty('--stick-y', `${this.data.y * radius}px`);
    }

    private resetStick() {
        const id = this.stickContact;
        this.stickContact = undefined;
        if (typeof id === 'number' && this.stick.hasPointerCapture(id)) this.stick.releasePointerCapture(id);
        this.data.x = this.data.y = 0;
        this.stick.style.removeProperty('--stick-x');
        this.stick.style.removeProperty('--stick-y');
    }

    private updateButtons() {
        this.data.buttons = PspCtrlButtons.none;
        for (const button of this.contacts.values()) {
            this.data.buttons |= buttons[button.dataset.pspButton as keyof typeof buttons];
        }
    }
}
