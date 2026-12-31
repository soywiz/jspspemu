import { PspControllerContributor, PspCtrlButtons } from '../core/controller';

export const touchButtons = {
    up: PspCtrlButtons.up, down: PspCtrlButtons.down,
    left: PspCtrlButtons.left, right: PspCtrlButtons.right,
    triangle: PspCtrlButtons.triangle, square: PspCtrlButtons.square,
    cross: PspCtrlButtons.cross, circle: PspCtrlButtons.circle,
    leftTrigger: PspCtrlButtons.leftTrigger, rightTrigger: PspCtrlButtons.rightTrigger,
    select: PspCtrlButtons.select, start: PspCtrlButtons.start,
};

export class Html5Touch extends PspControllerContributor {
    private contacts = new Map<number, PspCtrlButtons>();
    private held = PspCtrlButtons.none;
    private pending = PspCtrlButtons.none;
    debugButtons = PspCtrlButtons.none;
    private stick: HTMLElement;
    private thumb: HTMLElement;
    private stickContact?: number;
    private pad: HTMLElement;
    private controls: HTMLButtonElement[];

    constructor(private root: HTMLElement) {
        super();
        this.stick = root.querySelector('[data-psp-stick]')!;
        this.thumb = this.stick.querySelector('span')!;
        this.pad = root.querySelector('.touch-left .touch-grid')!;
        this.controls = Array.from(root.querySelectorAll('[data-psp-button]'));
    }

    register() {
        this.root.addEventListener('touchstart', this.preventSelection, {passive: false});
        this.root.addEventListener('pointerdown', this.press);
        this.root.addEventListener('pointermove', this.move);
        this.root.addEventListener('pointerup', this.release);
        this.root.addEventListener('pointercancel', this.release);
        this.root.addEventListener('lostpointercapture', this.release);
        window.addEventListener('blur', this.clear);
        document.addEventListener('visibilitychange', this.clear);
    }

    unregister() {
        this.root.removeEventListener('touchstart', this.preventSelection);
        this.root.removeEventListener('pointerdown', this.press);
        this.root.removeEventListener('pointermove', this.move);
        this.root.removeEventListener('pointerup', this.release);
        this.root.removeEventListener('pointercancel', this.release);
        this.root.removeEventListener('lostpointercapture', this.release);
        window.removeEventListener('blur', this.clear);
        document.removeEventListener('visibilitychange', this.clear);
        this.clear();
    }

    computeFrame() {
        // Keep taps which began and ended between two controller samples.
        this.data.buttons = this.held | this.pending | this.debugButtons;
        this.pending = PspCtrlButtons.none;
    }

    clear = () => {
        this.contacts.clear();
        this.pending = this.data.buttons = PspCtrlButtons.none;
        this.debugButtons = PspCtrlButtons.none;
        this.updateButtons();
        if (this.stickContact !== undefined) this.resetStick();
    };

    // Safari can start its selection loupe before selectstart or contextmenu.
    // Only the pad is pointer-driven. Menu controls still need native taps and scrolling.
    private preventSelection = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
    };

    private press = (event: PointerEvent) => {
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        const id = event.pointerId;
        if (this.stick.contains(event.target)) {
            if (this.stickContact !== undefined) return;
            this.stickContact = id;
            this.moveStick(id, event.clientX, event.clientY);
        } else {
            this.contacts.set(id, this.hit(event.target, event.clientX, event.clientY));
            this.updateButtons();
        }
        event.preventDefault();
        if (event.isTrusted) this.root.setPointerCapture(id);
    };

    private move = (event: PointerEvent) => {
        const {pointerId: id, clientX: x, clientY: y} = event;
        if (this.stickContact === id) return this.moveStick(id, x, y);
        if (!this.contacts.has(id)) return;
        // Captured events still target the root after a finger slides off a key.
        this.contacts.set(id, this.hit(document.elementFromPoint(x, y), x, y));
        this.updateButtons();
    };

    private hit(target: Element | null, x: number, y: number) {
        if (!target || !this.root.contains(target)) return PspCtrlButtons.none;
        if (this.pad.contains(target)) {
            const rect = this.pad.getBoundingClientRect();
            const dx = (x - rect.left) / rect.width - .5;
            const dy = (y - rect.top) / rect.height - .5;
            const threshold = Math.max(.11, Math.max(Math.abs(dx), Math.abs(dy)) * .45);
            return (dx < -threshold ? touchButtons.left : dx > threshold ? touchButtons.right : 0) |
                (dy < -threshold ? touchButtons.up : dy > threshold ? touchButtons.down : 0);
        }
        const key = target.closest<HTMLElement>('[data-psp-button]')?.dataset.pspButton;
        return touchButtons[key as keyof typeof touchButtons] ?? PspCtrlButtons.none;
    }

    private release = (event: PointerEvent) => {
        const id = event.pointerId;
        if (this.stickContact === id) this.resetStick();
        if (!this.contacts.delete(id)) return;
        this.updateButtons();
        if (event.type !== 'pointerup') this.pending &= this.held;
    };

    private moveStick(id: number, x: number, y: number) {
        if (id !== this.stickContact) return;
        const bounds = this.stick.getBoundingClientRect();
        const radius = (bounds.width - this.thumb.offsetWidth) / 2;
        if (radius <= 0) return;
        const dx = x - (bounds.left + bounds.width / 2);
        const dy = y - (bounds.top + bounds.height / 2);
        // The cap moves in a circle, but the PSP accepts a square range of axis values.
        // Scale along the same ray so half travel still gives half throw at any angle.
        const distance = Math.hypot(dx, dy);
        const travel = Math.min(1, distance / radius);
        const gain = distance ? travel / Math.max(Math.abs(dx), Math.abs(dy)) : 0;
        this.data.x = dx * gain;
        this.data.y = dy * gain;
        const visual = radius / Math.max(radius, distance);
        this.stick.style.setProperty('--stick-x', `${dx * visual}px`);
        this.stick.style.setProperty('--stick-y', `${dy * visual}px`);
    }

    private resetStick() {
        this.stickContact = undefined;
        this.data.x = this.data.y = 0;
        this.stick.style.removeProperty('--stick-x');
        this.stick.style.removeProperty('--stick-y');
    }

    private updateButtons() {
        let held = PspCtrlButtons.none;
        for (const mask of this.contacts.values()) held |= mask;
        if (held === this.held) return;
        this.pending |= held & ~this.held;
        this.held = held;
        for (const button of this.controls) {
            button.toggleAttribute('data-pressed', !!(held & touchButtons[button.dataset.pspButton as keyof typeof touchButtons]));
        }
    }
}
