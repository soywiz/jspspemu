import type {SavedataPicker, ScreenshotPreviewResponse} from "../emu/context";
import {PspDateFormat} from "../hle/config";
import {PspLanguages} from "../hle/structs";

const labels = {
    [PspLanguages.JAPANESE]: ['ロード', 'セーブデータがありません。', 'ロードが完了しました。', 'ロードに失敗しました。', '破損データ'],
    [PspLanguages.ENGLISH]: ['Load', 'There is no saved data.', 'Load completed.', 'Load failed.', 'Corrupted data'],
    [PspLanguages.FRENCH]: ['Chargement', 'Aucune donnée sauvegardée.', 'Chargement terminé.', 'Échec du chargement.', 'Données endommagées'],
    [PspLanguages.SPANISH]: ['Cargar', 'No hay datos guardados.', 'Carga completada.', 'Error al cargar.', 'Datos dañados'],
    [PspLanguages.GERMAN]: ['Laden', 'Keine Speicherdaten vorhanden.', 'Laden abgeschlossen.', 'Laden fehlgeschlagen.', 'Defekte Daten'],
    [PspLanguages.ITALIAN]: ['Carica', 'Non ci sono dati salvati.', 'Caricamento completato.', 'Caricamento non riuscito.', 'Dati danneggiati'],
    [PspLanguages.DUTCH]: ['Laden', 'Er zijn geen opgeslagen gegevens.', 'Laden voltooid.', 'Laden mislukt.', 'Beschadigde gegevens'],
    [PspLanguages.PORTUGUESE]: ['Carregar', 'Não há dados guardados.', 'Carregamento concluído.', 'Erro ao carregar.', 'Dados danificados'],
    [PspLanguages.RUSSIAN]: ['Загрузка', 'Нет сохранённых данных.', 'Загрузка завершена.', 'Ошибка загрузки.', 'Данные повреждены'],
    [PspLanguages.KOREAN]: ['불러오기', '저장 데이터가 없습니다.', '불러오기가 완료되었습니다.', '불러오기에 실패했습니다.', '손상된 데이터'],
    [PspLanguages.TRADITIONAL_CHINESE]: ['載入', '沒有保存資料。', '載入完成。', '載入失敗。', '資料已損壞'],
    [PspLanguages.SIMPLIFIED_CHINESE]: ['载入', '没有保存数据。', '载入完成。', '载入失败。', '数据已损坏'],
};

const saveLabels = {
    [PspLanguages.JAPANESE]: ['セーブ', '新規作成', 'セーブが完了しました。', 'セーブに失敗しました。', '上書きしますか？'],
    [PspLanguages.ENGLISH]: ['Save', 'New save data', 'Save completed.', 'Save failed.', 'Overwrite this saved data?'],
    [PspLanguages.FRENCH]: ['Sauvegarder', 'Nouvelle sauvegarde', 'Sauvegarde terminée.', 'Échec de la sauvegarde.', 'Écraser cette sauvegarde ?'],
    [PspLanguages.SPANISH]: ['Guardar', 'Ranura vacía', 'Guardado completado.', 'Error al guardar.', '¿Sobrescribir estos datos guardados?'],
    [PspLanguages.GERMAN]: ['Speichern', 'Neue Speicherdaten', 'Speichern abgeschlossen.', 'Speichern fehlgeschlagen.', 'Diese Speicherdaten überschreiben?'],
    [PspLanguages.ITALIAN]: ['Salva', 'Nuovo salvataggio', 'Salvataggio completato.', 'Salvataggio non riuscito.', 'Sovrascrivere questo salvataggio?'],
    [PspLanguages.DUTCH]: ['Opslaan', 'Nieuwe opslag', 'Opslaan voltooid.', 'Opslaan mislukt.', 'Deze gegevens overschrijven?'],
    [PspLanguages.PORTUGUESE]: ['Guardar', 'Novos dados', 'Dados guardados.', 'Erro ao guardar.', 'Substituir estes dados guardados?'],
    [PspLanguages.RUSSIAN]: ['Сохранить', 'Новое сохранение', 'Сохранение завершено.', 'Ошибка сохранения.', 'Перезаписать эти данные?'],
    [PspLanguages.KOREAN]: ['저장', '새 저장 데이터', '저장했습니다.', '저장에 실패했습니다.', '덮어쓰시겠습니까?'],
    [PspLanguages.TRADITIONAL_CHINESE]: ['保存', '新增保存資料', '保存完畢。', '保存失敗。', '要覆蓋此保存資料嗎？'],
    [PspLanguages.SIMPLIFIED_CHINESE]: ['保存', '新建保存数据', '保存完成。', '保存失败。', '要覆盖此保存数据吗？'],
};

export function overwriteQuestion(language: PspLanguages, title: string) {
    return (saveLabels[language] ?? saveLabels[PspLanguages.ENGLISH])[4] + (title ? '\n' + title : '');
}

function timestamp(ms: number, {dateFormat, use12HourClock}: SavedataPicker) {
    if (!ms) return '';
    const pad = (value: number) => String(value).padStart(2, '0');
    const t = new Date(ms);
    const y = t.getFullYear(), m = pad(t.getMonth() + 1), d = pad(t.getDate());
    const date = dateFormat === PspDateFormat.DDMMYYYY ? [d, m, y] : dateFormat === PspDateFormat.MMDDYYYY ? [m, d, y] : [y, m, d];
    const hour = t.getHours();
    const time = pad(use12HourClock ? hour % 12 || 12 : hour) + ':' + pad(t.getMinutes());
    return date.join('/') + '   ' + time + (use12HourClock ? (hour >= 12 ? ' PM' : ' AM') : '');
}

export class SavedataView {
    private readonly icons = this.view.querySelector<HTMLElement>('.psp-save-icons')!;
    private readonly info = this.view.querySelector<HTMLElement>('.psp-save-info')!;
    private readonly detail = this.view.querySelector<HTMLElement>('.psp-save-detail')!;
    private readonly buttons: HTMLButtonElement[] = [];
    private readonly urls: string[] = [];
    private readonly screenshotUrls = new Map<number, string>();
    private readonly screenshotRequests = new Set<number>();
    private selected: number;
    private readonly strings: string[];
    private wheelDistance = 0;
    private lastWheelTime = -Infinity;

    constructor(private view: HTMLElement, private data: SavedataPicker, language: PspLanguages,
                private finish: (answer: string | null) => void) {
        const load = labels[language] ?? labels[PspLanguages.ENGLISH];
        const save = saveLabels[language] ?? saveLabels[PspLanguages.ENGLISH];
        this.strings = data.saving ? [...save.slice(0, 4), load[4]] : load;
        if (data.screenshotPreviews) {
            const screenshotLabels = language === PspLanguages.SPANISH
                ? [data.saving ? 'Guardar captura' : 'Capturas', data.saving ? 'Nueva captura' : 'No hay capturas.']
                : [data.saving ? 'Save screenshot' : 'Screenshots', data.saving ? 'New screenshot' : 'There are no screenshots.'];
            this.strings = [...screenshotLabels, ...this.strings.slice(2)];
            data.screenshotPreviews.onmessage = ({data}: MessageEvent<ScreenshotPreviewResponse>) => this.showScreenshotPreview(data);
        }
        this.selected = data.selected;
        const {entries, phase} = data;
        this.setText('heading', this.strings[0]);
        this.setText('notice', !entries.length ? this.strings[1] : phase === 'loaded' || phase === 'saved' ? this.strings[2] :
            phase === 'failed' ? this.strings[3] : '');
        this.info.hidden = !entries.length;
        this.view.hidden = false;
        this.view.classList.toggle('has-result', phase !== 'list');
        for (const [i, entry] of entries.entries()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('aria-label', entry.empty ? this.strings[1] + ' ' + (i + 1) :
                entry.saveTitle || entry.title || entry.name || String(i + 1));
            if (entry.empty) button.textContent = '+';
            button.disabled = phase !== 'list';
            button.onclick = () => this.selected === i ? this.confirm() : this.select(i);
            if (entry.icon) {
                const image = document.createElement('img');
                image.alt = '';
                image.onerror = () => image.remove();
                image.src = URL.createObjectURL(new Blob([Uint8Array.from(entry.icon)], {type: 'image/png'}));
                this.urls.push(image.src);
                button.append(image);
            }
            this.buttons.push(button);
            this.icons.append(button);
        }
        if (entries.length) this.select(this.selected);
        else this.setText('count', '');
        if (phase === 'list' && entries.length > 1) this.view.addEventListener('wheel', this.onWheel, {passive: false});
    }

    private readonly onWheel = (event: WheelEvent) => {
        const {deltaMode, deltaX, deltaY, timeStamp} = event;
        if (!deltaY || Math.abs(deltaX) > Math.abs(deltaY) || event.ctrlKey || event.shiftKey) return;
        if (this.detail.contains(event.target as Node) && this.detail.scrollHeight > this.detail.clientHeight) return;
        event.preventDefault();
        // Combine small trackpad events within one gesture. A wheel step or a
        // large pixel delta moves at most one slot, like a directional press.
        const step = 40;
        if (timeStamp - this.lastWheelTime > 200 || this.wheelDistance * deltaY < 0) this.wheelDistance = 0;
        this.lastWheelTime = timeStamp;
        this.wheelDistance += deltaMode === WheelEvent.DOM_DELTA_PIXEL ? deltaY : Math.sign(deltaY) * step;
        if (Math.abs(this.wheelDistance) < step) return;
        this.move(Math.sign(this.wheelDistance));
        this.wheelDistance = 0;
    };

    private setText(part: string, value: string) {
        this.view.querySelector<HTMLElement>('.psp-save-' + part)!.textContent = value;
    }

    private select(index: number) {
        const direction = Math.sign(index - this.selected);
        this.selected = index;
        const {entries, phase} = this.data;
        const current = entries[index];
        // Keep one thumbnail just beyond each clipped edge so it can slide in.
        // Translate in units of the full 80-pixel icon before scaling to 45px.
        this.buttons.forEach((button, i) => {
            const offset = i - index;
            button.hidden = Math.abs(offset) > 3;
            button.tabIndex = offset ? -1 : 0;
            button.setAttribute('aria-current', String(!offset));
            const y = offset * 45 + (offset < 0 ? -13 : offset > 0 ? 48 : 0);
            button.style.setProperty('--slot-y', y / 80 * 100 + '%');
        });
        this.updateScreenshotPreviews();
        this.setText('count', phase === 'list' ? (index + 1) + ' / ' + entries.length : '');
        this.setText('title', current.empty ? this.strings[1] : current.broken ? this.strings[4] : current.title || current.name);
        this.setText('stats', current.empty ? '' : timestamp(current.modified, this.data) + '    ' + Math.floor(current.size / 1024) + ' KB');
        this.setText('name', this.data.screenshotPreviews ? '' : current.saveTitle || current.name);
        this.setText('detail', current.detail);
        this.detail.scrollTop = 0;
        if (direction && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
            for (const animation of this.info.getAnimations()) animation.cancel();
            this.info.animate([
                {opacity: .3, transform: `translateY(${direction * .85}em)`},
                {opacity: 1, transform: 'translateY(0)'},
            ], {duration: 180, easing: 'cubic-bezier(.2,.8,.25,1)'});
        }
        this.focus();
    }

    private updateScreenshotPreviews() {
        const port = this.data.screenshotPreviews;
        if (!port) return;
        for (const index of this.screenshotRequests) {
            if (Math.abs(index - this.selected) <= 1) continue;
            const url = this.screenshotUrls.get(index);
            if (url) {
                URL.revokeObjectURL(url);
                this.screenshotUrls.delete(index);
                this.buttons[index].replaceChildren();
            }
            this.screenshotRequests.delete(index);
        }
        for (let index = this.selected - 1; index <= this.selected + 1; index++) {
            const entry = this.data.entries[index];
            if (!entry || entry.empty || this.screenshotRequests.has(index)) continue;
            this.screenshotRequests.add(index);
            port.postMessage(index);
        }
    }

    private showScreenshotPreview({index, bytes}: ScreenshotPreviewResponse) {
        if (!bytes || !this.screenshotRequests.has(index) || this.screenshotUrls.has(index)) return;
        const type = /\.png$/i.test(this.data.entries[index].name) ? 'image/png' : 'image/jpeg';
        const url = URL.createObjectURL(new Blob([bytes], {type}));
        const image = document.createElement('img');
        image.alt = '';
        image.src = url;
        image.onerror = () => image.remove();
        this.screenshotUrls.set(index, url);
        this.buttons[index].append(image);
    }

    focus() { this.buttons[this.selected]?.focus({preventScroll: true}); }

    move(direction: number) {
        const next = this.selected + direction;
        if (this.buttons[next]) this.select(next);
    }

    confirm() {
        if (this.data.phase === 'loaded' || this.data.phase === 'saved') this.finish(null);
        else if (this.data.phase === 'list' && this.buttons.length) this.finish(this.data.entries[this.selected].name);
    }

    close() {
        this.view.removeEventListener('wheel', this.onWheel);
        this.data.screenshotPreviews?.close();
        this.view.hidden = true;
        this.icons.replaceChildren();
        for (const url of this.urls) URL.revokeObjectURL(url);
        for (const url of this.screenshotUrls.values()) URL.revokeObjectURL(url);
    }
}
