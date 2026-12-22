import {t} from './locale';
import {memoryStickDirectories, type SaveMirror, StorageVfs} from '../hle/vfs/vfs_storage';

function sizeLabel(bytes: number) {
    const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
    const number = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 1});
    return number.format(bytes / 1024 ** unit) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit];
}

export function setupMemoryStick(mount: () => Promise<SaveMirror | undefined>) {
    let card: StorageVfs;
    const dialog = document.querySelector<HTMLDialogElement>('#stick')!;
    const path = document.getElementById('stick-path')!;
    const entries = document.getElementById('stick-entries')!;
    const status = document.getElementById('stick-status')!;
    const back = document.getElementById('stick-back')!;
    const folders: string[] = [];
    let request: AbortController | undefined;

    async function download(file: string, name: string, signal: AbortSignal) {
        try {
            const bytes = await card.readAllAsync(file);
            if (signal.aborted) return;
            const link = document.createElement('a');
            link.download = name;
            link.href = URL.createObjectURL(new Blob([bytes], {type: 'application/octet-stream'}));
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        } catch {
            if (!signal.aborted) status.textContent = t('No se pudo leer el archivo.');
        }
    }

    async function browse(restore?: string) {
        request?.abort();
        request = new AbortController();
        const {signal} = request;
        const directory = folders.join('/');
        path.textContent = 'ms0:/' + (directory ? directory + '/' : '');
        entries.replaceChildren();
        status.textContent = t('Cargando…');
        try {
            const items = await card.browseAsync(directory, signal);
            if (signal.aborted) return;
            items.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) ||
                a.name.localeCompare(b.name, document.documentElement.lang, {numeric: true}));
            status.textContent = items.length ? '' : t('Carpeta vacía');
            let selected: HTMLButtonElement | undefined;
            for (const {name, size, isDirectory} of items) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'button';
                button.innerHTML = '<svg aria-hidden="true"><use href="#i-' + (isDirectory ? 'folder' : 'file') +
                    '"/></svg><bdi></bdi><small></small><svg aria-hidden="true"><use href="#i-' +
                    (isDirectory ? 'back' : 'install') + '"/></svg>';
                button.querySelector('bdi')!.textContent = name;
                if (isDirectory) {
                    button.classList.add('folder');
                    button.onclick = () => { folders.push(name); void browse(); };
                } else {
                    button.querySelector('small')!.textContent = sizeLabel(size);
                    button.title = t('Descargar archivo');
                    button.setAttribute('aria-label', button.title + ' · ' + name + ' · ' + sizeLabel(size));
                    button.onclick = () => void download(directory ? directory + '/' + name : name, name, signal);
                }
                entries.append(button);
                if (name === restore) selected = button;
            }
            const target = selected ?? entries.querySelector('button') ?? back;
            target.focus({preventScroll: true});
            target.scrollIntoView({block: 'nearest'});
        } catch {
            if (signal.aborted) return;
            status.textContent = t('No se pudo abrir la Memory Stick.');
            back.focus();
        }
    }

    function up(event: Event) {
        if (!folders.length) return;
        event.preventDefault();
        void browse(folders.pop());
    }
    dialog.oncancel = up;
    back.onclick = up;
    dialog.onclose = () => {
        request?.abort();
        entries.replaceChildren();
    };
    document.getElementById('show-stick')!.onclick = async () => {
        card = new StorageVfs('psp_storage', memoryStickDirectories, await mount());
        folders.length = 0;
        dialog.showModal();
        void browse();
    };
}
