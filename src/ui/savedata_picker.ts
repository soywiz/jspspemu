import type {SavedataPicker} from "../emu/context";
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
    private readonly buttons: HTMLButtonElement[] = [];
    private readonly urls: string[] = [];
    private selected: number;
    private readonly strings: string[];

    constructor(private view: HTMLElement, private data: SavedataPicker, language: PspLanguages,
                private finish: (answer: string | null) => void) {
        this.strings = labels[language] ?? labels[PspLanguages.ENGLISH];
        this.selected = data.selected;
        const {entries, phase} = data;
        this.setText('heading', this.strings[0]);
        this.setText('notice', !entries.length ? this.strings[1] : phase === 'loaded' ? this.strings[2] :
            phase === 'failed' ? this.strings[3] : '');
        this.view.querySelector<HTMLElement>('.psp-save-info')!.hidden = !entries.length;
        this.view.hidden = false;
        this.view.classList.toggle('has-result', phase !== 'list');
        for (const [i, entry] of entries.entries()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('aria-label', entry.saveTitle || entry.title || entry.name || String(i + 1));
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
    }

    private setText(part: string, value: string) {
        this.view.querySelector<HTMLElement>('.psp-save-' + part)!.textContent = value;
    }

    private select(index: number) {
        this.selected = index;
        const {entries, phase} = this.data;
        const current = entries[index];
        // The selected icon stays at the center. Only its neighbours move.
        this.buttons.forEach((button, i) => {
            const offset = i - index;
            button.hidden = Math.abs(offset) > 2;
            button.tabIndex = offset ? -1 : 0;
            button.setAttribute('aria-current', String(!offset));
            button.style.top = (offset === 0 ? 97 : offset < 0 ? 84 + 45 * offset : 145 + 45 * offset) / 2.72 + '%';
        });
        this.setText('count', phase === 'list' ? (index + 1) + ' / ' + entries.length : '');
        this.setText('title', current.broken ? this.strings[4] : current.title || current.name);
        this.setText('stats', timestamp(current.modified, this.data) + '    ' + Math.floor(current.size / 1024) + ' KB');
        this.setText('name', current.saveTitle || current.name);
        this.setText('detail', current.detail);
        this.focus();
    }

    focus() { this.buttons[this.selected]?.focus({preventScroll: true}); }

    move(direction: number) {
        const next = this.selected + direction;
        if (this.buttons[next]) this.select(next);
    }

    confirm() {
        if (this.data.phase === 'loaded') this.finish(null);
        else if (this.data.phase === 'list' && this.buttons.length) this.finish(this.data.entries[this.selected].name);
    }

    close() {
        this.view.hidden = true;
        this.icons.replaceChildren();
        for (const url of this.urls) URL.revokeObjectURL(url);
    }
}
