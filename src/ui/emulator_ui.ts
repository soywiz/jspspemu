import {PspCtrlButtons} from "../core/controller";
import type {SystemMessageOptions, SystemMessageResult, SystemProgressRow} from "../emu/context";
import {Html5Gamepad} from "../html5/Html5Gamepad";
import {inputBindings, physicalKey} from '../html5/input_bindings';
import {PspLanguages} from "../hle/structs";
import {normalizeOskText} from "../hle/osk";
import {overwriteQuestion, SavedataView} from "./savedata_picker";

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
    private readonly saveView = this.dialog.querySelector<HTMLElement>('.psp-save-view')!;
    private picker?: SavedataView;
    private readonly text = this.dialog.querySelector<HTMLElement>('.psp-dialog-message')!;
    private readonly progress = this.dialog.querySelector<HTMLElement>('.psp-dialog-progress')!;
    private readonly accept = this.dialog.querySelector<HTMLButtonElement>('[data-answer="yes"]')!;
    private readonly decline = this.dialog.querySelector<HTMLButtonElement>('[data-answer="no"]')!;
    private readonly browserLink = this.dialog.querySelector<HTMLAnchorElement>('[data-answer="browser"]')!;
    private readonly back = this.dialog.querySelector<HTMLButtonElement>('[data-answer="back"]')!;
    private readonly enterHint = this.dialog.querySelector<HTMLElement>('.psp-dialog-enter')!;
    private readonly keyboard = this.dialog.querySelector<HTMLElement>('.psp-keyboard')!;
    private readonly input = this.keyboard.querySelector('input')!;
    private readonly keys = this.keyboard.querySelector<HTMLElement>('.psp-keys')!;
    private readonly gamepad = new Html5Gamepad();
    private requests: DialogRequest[] = [];
    private active?: DialogRequest;
    private focused?: HTMLElement;
    private frame = 0;
    private previousButtons = 0;
    private armedButtons = 0;
    private previousDirection = 0;

    constructor(private dialog: HTMLDialogElement, private captureInput: (active: boolean) => void) {
        this.accept.addEventListener('click', () => this.active?.finish(this.active.options.input ? this.input.value : true));
        this.input.addEventListener('input', event => {
            if (!(event as InputEvent).isComposing) this.normalizeInput();
        });
        this.input.addEventListener('compositionend', () => this.normalizeInput());
        this.decline.addEventListener('click', () => this.active?.finish(false));
        this.browserLink.addEventListener('click', event => {
            const request = this.active;
            if (!request?.options.browser?.url) {
                event.preventDefault();
                return;
            }
            // Let the browser use the current href before another dialog can replace it.
            setTimeout(() => { if (this.active === request) request.finish(true); }, 0);
        });
        this.back.addEventListener('click', () => this.cancel());
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            this.cancel();
        });
        dialog.addEventListener('keydown', event => this.handleKey(event));
        dialog.addEventListener('focusin', event => {
            if (event.target instanceof HTMLElement) this.focused = event.target;
        });
    }

    show(message: string, options: SystemMessageOptions = {}): Promise<SystemMessageResult> {
        if (options.signal?.aborted) {
            options.progress?.close();
            return Promise.resolve(undefined);
        }
        return new Promise(resolve => {
            const abort = () => request.finish();
            const request: DialogRequest = {
                message, options,
                finish: answer => {
                    options.signal?.removeEventListener('abort', abort);
                    options.progress?.close();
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

    focus() {
        if (!this.active) return false;
        this.resetGamepadInput();
        if (this.focused?.isConnected && !this.focused.hidden) this.focused.focus({preventScroll: true});
        else this.focusDefault();
        return true;
    }

    private openNext() {
        if (this.active) return;
        const request = this.requests.shift();
        if (!request) return;
        this.active = request;
        const {yesNo, defaultNo, canCancel, cancelOnly, swapButtons, browser, progress, language = PspLanguages.ENGLISH} = request.options;
        const [yesLabel, noLabel, okLabel, enterLabel, backLabel] = dialogLabels[language] ?? dialogLabels[PspLanguages.ENGLISH];
        this.text.textContent = request.options.overwriteSavedata ? overwriteQuestion(language, request.message) : request.message;
        this.text.classList.toggle('selectable', request.options.selectableText === true);
        const {input, savedata} = request.options;
        if (savedata) this.picker = new SavedataView(this.saveView, savedata, language, request.finish);
        this.enterHint.hidden = !!cancelOnly || (browser !== undefined && !browser.url) ||
            (!!savedata && (!savedata.entries.length || savedata.phase !== 'list'));
        this.keyboard.hidden = !input;
        if (input) {
            this.input.type = input.password ? 'password' : 'text';
            this.input.maxLength = input.maxLength;
            this.input.value = input.value;
            this.renderKeys(input.type);
        }
        this.accept.textContent = yesNo ? yesLabel : okLabel;
        this.accept.hidden = !!cancelOnly || browser !== undefined;
        this.decline.textContent = noLabel;
        this.decline.hidden = !yesNo;
        this.browserLink.hidden = !browser?.url;
        if (browser?.url) this.browserLink.href = browser.url;
        else this.browserLink.removeAttribute('href');
        this.browserLink.textContent = language === PspLanguages.SPANISH ? 'Abrir en el navegador' : 'Open in browser';
        this.back.hidden = canCancel === false;
        this.enterHint.querySelector('use')!.setAttribute('href', swapButtons ? '#psp-circle' : '#psp-cross');
        this.back.querySelector('use')!.setAttribute('href', swapButtons ? '#psp-cross' : '#psp-circle');
        this.enterHint.querySelector('span')!.textContent = enterLabel;
        this.back.querySelector('span')!.textContent = backLabel;
        this.progress.hidden = !progress;
        this.progress.replaceChildren();
        if (progress) progress.onmessage = ({data}: MessageEvent<SystemProgressRow[]>) => this.renderProgress(data);
        this.dialog.show();
        this.focusDefault();
        if (input) this.input.select();
        this.captureInput(true);
        this.resetGamepadInput();
        this.frame = requestAnimationFrame(this.pollGamepad);
    }

    private resetGamepadInput() {
        this.gamepad.computeFrame();
        this.previousButtons = this.gamepad.data.buttons;
        this.previousDirection = this.gamepadDirection();
        this.armedButtons = 0;
    }

    private focusDefault() {
        const {input, browser, cancelOnly, yesNo, defaultNo} = this.active!.options;
        if (this.picker) {
            if (this.enterHint.hidden) this.back.focus();
            else this.picker.focus();
        } else if (input) {
            this.input.focus();
        } else if (browser) {
            (browser.url ? this.browserLink : this.back).focus();
        } else if (cancelOnly) {
            this.back.focus();
        } else (yesNo && defaultNo ? this.decline : this.accept).focus();
    }

    private close() {
        cancelAnimationFrame(this.frame);
        this.picker?.close();
        this.picker = undefined;
        this.input.value = '';
        this.keys.replaceChildren();
        this.dialog.close();
        this.focused = undefined;
        this.captureInput(false);
    }

    private renderProgress(rows: SystemProgressRow[]) {
        this.progress.replaceChildren(...rows.map(({label, percent}) => {
            const row = document.createElement('li');
            row.className = 'game-sharing-progress';
            const player = document.createElement('bdi');
            player.textContent = label;
            const bar = document.createElement('progress');
            bar.max = 100;
            bar.value = percent;
            bar.setAttribute('aria-label', label);
            const text = document.createElement('span');
            text.textContent = `${percent}%`;
            row.append(player, bar, text);
            return row;
        }));
    }

    private cancel() {
        if (this.active && this.active.options.canCancel !== false) this.active.finish(null);
    }

    private chooseFocused() {
        if (this.active?.options.cancelOnly) return;
        if (this.picker && (this.enterHint.hidden || document.activeElement !== this.back)) this.picker.confirm();
        else if (document.activeElement === this.back) this.cancel();
        else if (document.activeElement === this.decline) this.decline.click();
        else if (this.active?.options.browser) {
            if (!this.browserLink.hidden) this.browserLink.click();
        }
        else if (document.activeElement instanceof HTMLButtonElement && this.keys.contains(document.activeElement)) {
            document.activeElement.click();
        } else this.accept.click();
    }

    private normalizeInput() {
        const options = this.active?.options.input;
        if (!options) return;
        const input = this.input;
        const normalized = normalizeOskText(input.value, options.type, options.maxLength);
        if (input.value === normalized) return;
        const caret = normalizeOskText(input.value.slice(0, input.selectionStart ?? 0), options.type, options.maxLength).length;
        input.value = normalized;
        input.setSelectionRange(caret, caret);
    }

    private renderKeys(type: number) {
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const pages = Array.from(new Set([letters, letters.toLowerCase(), '1234567890.,!?-+_@:/#%&*()']
            .map(page => normalizeOskText(page, type, page.length)).filter(Boolean)));
        const add = (label: string, press: () => void) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.addEventListener('click', press);
            this.keys.append(button);
            return button;
        };
        const insert = (char: string) => {
            const input = this.input;
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? start;
            if (input.value.length - (end - start) + char.length > input.maxLength) return;
            const from = char === '' && start === end ? Math.max(0, start - 1) : start;
            input.setRangeText(char, from, end, 'end');
        };
        const render = (page: number, focusPageSwitch = false) => {
            this.keys.replaceChildren();
            for (const char of pages[page]) add(char, () => insert(char));
            if (pages.length > 1) {
                const next = (page + 1) % pages.length;
                const pageSwitch = add(pages[next].slice(0, 3), () => render(next, true));
                if (focusPageSwitch) pageSwitch.focus({preventScroll: true});
            }
            if (normalizeOskText(' ', type, 1)) add('␣', () => insert(' '));
            add('⌫', () => insert(''));
        };
        render(0);
    }

    private select(direction: number) {
        if (this.picker) {
            if (Math.abs(direction) === 10) this.picker.move(Math.sign(direction));
        } else if (this.active?.options.input) {
            const keys = Array.from(this.keys.querySelectorAll('button'));
            keys.push(this.accept);
            const current = keys.findIndex(button => button === document.activeElement);
            const next = current < 0 ? 0 : current + direction;
            keys[Math.max(0, Math.min(next, keys.length - 1))].focus();
        } else if (this.active?.options.browser) {
            (direction < 0 && !this.browserLink.hidden ? this.browserLink : this.back).focus();
        } else if (this.active?.options.yesNo) (direction < 0 ? this.accept : this.decline).focus();
    }

    private handleKey(event: KeyboardEvent) {
        if (!this.active || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const key = event.key.toLowerCase();
        if (event.target === this.input && !['enter', 'escape', 'arrowdown'].includes(key)) return;
        const action = inputBindings.keyboardAction(physicalKey(event));
        if (key === 'arrowleft' || action === 'left' || action === 'analogLeft') this.select(-1);
        else if (key === 'arrowright' || action === 'right' || action === 'analogRight') this.select(1);
        else if (key === 'arrowup' || action === 'up' || action === 'analogUp') this.select(-10);
        else if (key === 'arrowdown' || action === 'down' || action === 'analogDown') this.select(10);
        else if (key === 'enter' || key === ' ' || action === 'start' || action === (this.active.options.swapButtons ? 'circle' : 'cross')) {
            if (!event.repeat) this.chooseFocused();
        } else if (key === 'escape' || action === (this.active.options.swapButtons ? 'cross' : 'circle')) {
            if (!event.repeat) this.cancel();
        } else return;
        event.preventDefault();
        event.stopPropagation();
    }

    private gamepadDirection() {
        const {buttons, x, y} = this.gamepad.data;
        if ((buttons & PspCtrlButtons.left) || x < -0.5) return -1;
        if ((buttons & PspCtrlButtons.right) || x > 0.5) return 1;
        if ((buttons & PspCtrlButtons.up) || y < -0.5) return -10;
        if ((buttons & PspCtrlButtons.down) || y > 0.5) return 10;
        return 0;
    }

    private pollGamepad = () => {
        const request = this.active;
        if (!request) return;
        this.gamepad.computeFrame();
        const {buttons} = this.gamepad.data;
        const direction = this.gamepadDirection();
        // Keep polling edges while the player overlay owns input, so held buttons
        // cannot confirm the PSP dialog when the overlay closes.
        if (this.dialog.closest('[inert]') || document.querySelector('dialog:modal')) {
            this.previousButtons = buttons;
            this.previousDirection = direction;
            this.armedButtons = 0;
            this.frame = requestAnimationFrame(this.pollGamepad);
            return;
        }
        if (direction && direction !== this.previousDirection) this.select(direction);
        this.previousDirection = direction;
        const released = this.armedButtons & this.previousButtons & ~buttons;
        this.armedButtons = (this.armedButtons | (buttons & ~this.previousButtons)) & buttons;
        this.previousButtons = buttons;
        const {swapButtons} = request.options;
        const confirm = swapButtons ? PspCtrlButtons.circle : PspCtrlButtons.cross;
        const cancel = swapButtons ? PspCtrlButtons.cross : PspCtrlButtons.circle;
        if (request.options.input && (released & PspCtrlButtons.start)) this.accept.click();
        else if (released & (confirm | PspCtrlButtons.start)) this.chooseFocused();
        else if (released & cancel) this.cancel();
        if (request === this.active) this.frame = requestAnimationFrame(this.pollGamepad);
    };
}
