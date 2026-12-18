import {PspCtrlButtons} from "../core/controller";
import type {SystemMessageOptions, SystemMessageResult} from "../emu/context";
import {Html5Gamepad} from "../html5/Html5Gamepad";
import {PspLanguages} from "../hle/structs";

const dialogLabels = {
    [PspLanguages.JAPANESE]: ['はい', 'いいえ', 'OK', '決定', '戻る'],
    [PspLanguages.ENGLISH]: ['Yes', 'No', 'OK', 'Enter', 'Back'],
    [PspLanguages.FRENCH]: ['Oui', 'Non', 'OK', 'Valider', 'Retour'],
    [PspLanguages.SPANISH]: ['Sí', 'No', 'Aceptar', 'Aceptar', 'Volver'],
    [PspLanguages.GERMAN]: ['Ja', 'Nein', 'OK', 'Bestätigen', 'Zurück'],
    [PspLanguages.ITALIAN]: ['Sì', 'No', 'OK', 'Conferma', 'Indietro'],
    [PspLanguages.DUTCH]: ['Ja', 'Nee', 'OK', 'Bevestigen', 'Terug'],
    [PspLanguages.PORTUGUESE]: ['Sim', 'Não', 'OK', 'Confirmar', 'Voltar'],
    [PspLanguages.RUSSIAN]: ['Да', 'Нет', 'ОК', 'Выбрать', 'Назад'],
    [PspLanguages.KOREAN]: ['예', '아니요', '확인', '선택', '뒤로'],
    [PspLanguages.TRADITIONAL_CHINESE]: ['是', '否', '確定', '確認', '返回'],
    [PspLanguages.SIMPLIFIED_CHINESE]: ['是', '否', '确定', '确认', '返回'],
} as const;

export class EmulatorUI {
    static showError?: (message: string) => Promise<SystemMessageResult>;

    static async openMessageAsync(message: string) {
        console.error(message);
        await this.showError?.(message);
    }
}

interface DialogRequest {
    message: string;
    options: SystemMessageOptions;
    finish: (answer?: SystemMessageResult) => void;
}

export class SystemDialogs {
    private readonly text = this.dialog.querySelector<HTMLElement>('.psp-dialog-message')!;
    private readonly accept = this.dialog.querySelector<HTMLButtonElement>('[data-answer="yes"]')!;
    private readonly decline = this.dialog.querySelector<HTMLButtonElement>('[data-answer="no"]')!;
    private readonly back = this.dialog.querySelector<HTMLButtonElement>('[data-answer="back"]')!;
    private readonly enterHint = this.dialog.querySelector<HTMLElement>('.psp-dialog-enter')!;
    private readonly gamepad = new Html5Gamepad();
    private readonly resize = new ResizeObserver(() => this.position());
    private requests: DialogRequest[] = [];
    private active?: DialogRequest;
    private frame = 0;
    private previousButtons = 0;
    private armedButtons = 0;
    private previousDirection = 0;

    constructor(private dialog: HTMLDialogElement, private screen: HTMLElement, private captureInput: (active: boolean) => void) {
        this.accept.addEventListener('click', () => this.active?.finish(true));
        this.decline.addEventListener('click', () => this.active?.finish(false));
        this.back.addEventListener('click', () => this.cancel());
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            this.cancel();
        });
        dialog.addEventListener('keydown', event => this.handleKey(event));
    }

    show(message: string, options: SystemMessageOptions = {}): Promise<SystemMessageResult> {
        if (options.signal?.aborted) return Promise.resolve(undefined);
        return new Promise(resolve => {
            const abort = () => request.finish();
            const request: DialogRequest = {
                message, options,
                finish: answer => {
                    options.signal?.removeEventListener('abort', abort);
                    if (this.active === request) {
                        this.active = undefined;
                        this.close();
                        this.openNext();
                    } else {
                        this.requests = this.requests.filter(queued => queued !== request);
                    }
                    resolve(answer);
                },
            };
            this.requests.push(request);
            options.signal?.addEventListener('abort', abort, {once: true});
            this.openNext();
        });
    }

    dismissAll() {
        const queued = this.requests;
        this.requests = [];
        for (const request of queued) request.finish();
        this.active?.finish();
    }

    private position() {
        const {left, top, width, height} = this.screen.getBoundingClientRect();
        this.dialog.style.left = `${left}px`;
        this.dialog.style.top = `${top}px`;
        this.dialog.style.width = `${width}px`;
        this.dialog.style.height = `${height}px`;
    }

    private openNext() {
        if (this.active) return;
        const request = this.requests.shift();
        if (!request) return;
        this.active = request;
        const {yesNo, defaultNo, canCancel, swapButtons, language = PspLanguages.ENGLISH} = request.options;
        const [yesLabel, noLabel, okLabel, enterLabel, backLabel] = dialogLabels[language] ?? dialogLabels[PspLanguages.ENGLISH];
        this.text.textContent = request.message;
        this.accept.textContent = yesNo ? yesLabel : okLabel;
        this.decline.textContent = noLabel;
        this.decline.hidden = !yesNo;
        this.back.hidden = canCancel === false;
        this.enterHint.textContent = `${swapButtons ? '○' : '×'} ${enterLabel}`;
        this.back.textContent = `${swapButtons ? '×' : '○'} ${backLabel}`;
        this.position();
        this.dialog.showModal();
        (yesNo && defaultNo ? this.decline : this.accept).focus();
        this.captureInput(true);
        this.resize.observe(this.screen);
        this.gamepad.computeFrame();
        this.previousButtons = this.gamepad.data.buttons;
        this.previousDirection = this.gamepadDirection();
        this.armedButtons = 0;
        this.frame = requestAnimationFrame(this.pollGamepad);
    }

    private close() {
        cancelAnimationFrame(this.frame);
        this.resize.disconnect();
        this.dialog.close();
        this.captureInput(false);
    }

    private cancel() {
        if (this.active && this.active.options.canCancel !== false) this.active.finish(null);
    }

    private chooseFocused() {
        if (document.activeElement === this.back) this.cancel();
        else this.active?.finish(document.activeElement !== this.decline);
    }

    private select(direction: number) {
        if (this.active?.options.yesNo) (direction < 0 ? this.accept : this.decline).focus();
    }

    private handleKey(event: KeyboardEvent) {
        if (!this.active || event.altKey || event.ctrlKey || event.metaKey) return;
        const key = event.key.toLowerCase();
        if (key === 'arrowleft' || key === 'arrowup') this.select(-1);
        else if (key === 'arrowright' || key === 'arrowdown') this.select(1);
        else if (key === 'enter' || key === ' ' || key === (this.active.options.swapButtons ? 'd' : 's')) {
            if (!event.repeat) this.chooseFocused();
        } else if (key === 'escape' || key === (this.active.options.swapButtons ? 's' : 'd')) {
            if (!event.repeat) this.cancel();
        } else return;
        event.preventDefault();
        event.stopPropagation();
    }

    private gamepadDirection() {
        const {buttons, x, y} = this.gamepad.data;
        if ((buttons & (PspCtrlButtons.left | PspCtrlButtons.up)) || x < -0.5 || y < -0.5) return -1;
        if ((buttons & (PspCtrlButtons.right | PspCtrlButtons.down)) || x > 0.5 || y > 0.5) return 1;
        return 0;
    }

    private pollGamepad = () => {
        const request = this.active;
        if (!request) return;
        this.gamepad.computeFrame();
        const {buttons} = this.gamepad.data;
        const direction = this.gamepadDirection();
        if (direction && direction !== this.previousDirection) this.select(direction);
        this.previousDirection = direction;
        const released = this.armedButtons & this.previousButtons & ~buttons;
        this.armedButtons = (this.armedButtons | (buttons & ~this.previousButtons)) & buttons;
        this.previousButtons = buttons;
        const {swapButtons} = request.options;
        const confirm = swapButtons ? PspCtrlButtons.circle : PspCtrlButtons.cross;
        const cancel = swapButtons ? PspCtrlButtons.cross : PspCtrlButtons.circle;
        if (released & (confirm | PspCtrlButtons.start)) this.chooseFocused();
        else if (released & cancel) this.cancel();
        if (request === this.active) this.frame = requestAnimationFrame(this.pollGamepad);
    };
}
