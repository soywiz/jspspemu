import './emu/global';
import './ui/player.css';
import { saveStateSlots } from './emu/emulator';
import { EmulatorController } from './emu/emulator_controller';
import { WorkerEmulatorController } from './emu/worker_emulator_controller';
import { selectPlayerExecution } from './emu/player_execution';
import type { CpuBackend } from './core/cpu/cpu_core';
import { globalReferenced } from './emu/global';

globalReferenced();

function element<T extends HTMLElement = HTMLElement>(id: string) {
    return document.getElementById(id) as T;
}

const player = element('canvas_container');
const screen = element('player-screen');
const message = element('screen-message');
const dropMessage = element('drop-message');
const screenTitle = element('screen-title');
const description = element('screen-description');
const status = element('player-status');
const frameRate = element('frame-rate');
const game = element('player-game');
const fullscreen = element<HTMLButtonElement>('fullscreen');
const headerFullscreen = element<HTMLButtonElement>('header-fullscreen');
const stateSlot = element<HTMLSelectElement>('save-state-slot');
const saveStateButton = element<HTMLButtonElement>('save-state');
const loadStateButton = element<HTMLButtonElement>('load-state');
const touchControls = element('touch-buttons');
const touchToggle = element<HTMLButtonElement>('toggle-touch');
const developerPanel = element<HTMLDialogElement>('developer-tools');
const developerToggle = element<HTMLButtonElement>('show-developer-tools');
const workers = element<HTMLInputElement>('use-workers');
const workerStatus = element('worker-status');
const reloadForWorkers = element<HTMLButtonElement>('reload-for-workers');
const choose = element<HTMLButtonElement>('choose-file');
const fileInput = element<HTMLInputElement>('load_file');
const urlInput = element<HTMLInputElement>('game-url');
const openUrl = element<HTMLButtonElement>('open-url');
const backend = element<HTMLSelectElement>('cpu-backend');
const demoSearch = element<HTMLInputElement>('demo-search');
const demoList = element<HTMLUListElement>('demo-list');
const demoStatus = element('demo-status');
const demoSelection = element('demo-selection');
const share = element<HTMLButtonElement>('show-share');
const shareDialog = element<HTMLDialogElement>('share-dialog');
const shareLink = element<HTMLInputElement>('share-link');
const shareStatus = element('share-status');

for (const slot of saveStateSlots) stateSlot.add(new Option(`Slot ${slot}`, String(slot)));

let touchEnabled = matchMedia('(pointer: coarse)').matches;
let loading = false;
let playing = false;
type PlayerController = EmulatorController | WorkerEmulatorController;
let controller: PlayerController | undefined;
let currentLaunch: string | File | undefined;
let launchSequence = 0;
let changingState = false;
let frameRateTimer: number | undefined;

type Demo = { name: string, url: string, row: HTMLLIElement, button: HTMLButtonElement };
let demos: Demo[] = [];
let visibleDemos: Demo[] = [];
let highlightedDemo: Demo | undefined;

function updateDemoButtons() {
    for (const demo of demos) {
        demo.button.disabled = loading;
        demo.button.setAttribute('aria-current', String(playing && demo.url === currentLaunch));
    }
}

function highlightDemo(demo?: Demo) {
    highlightedDemo?.button.removeAttribute('data-highlighted');
    highlightedDemo = demo;
    demo?.button.setAttribute('data-highlighted', '');
    demoSelection.textContent = demo?.name ?? '';
}

function filterDemos() {
    const query = demoSearch.value.trim().toLowerCase();
    visibleDemos = demos.filter(demo => {
        const matches = demo.name.toLowerCase().includes(query);
        demo.row.hidden = !matches;
        return matches;
    });
    demoList.hidden = visibleDemos.length === 0;
    demoStatus.hidden = !demoList.hidden;
    demoStatus.textContent = demos.length ? 'No demos match your search.' : 'No demos available.';
    demoList.scrollTop = 0;
    highlightDemo(visibleDemos[0]);
}

async function loadSampleCatalog() {
    try {
        const response = await fetch('samples/index.json');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const samples: string[] = await response.json();
        const template = element<HTMLTemplateElement>('demo-row');
        demos = samples.map(name => {
            const url = `samples/${name.split('/').map(encodeURIComponent).join('/')}`;
            const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
            const button = row.querySelector('button')!;
            row.querySelector('.demo-name')!.textContent = name;
            button.addEventListener('click', () => void load(url));
            return { name, url, row, button };
        });
        demoList.append(...demos.map(demo => demo.row));
        demoSearch.disabled = demos.length === 0;
        updateDemoButtons();
        filterDemos();
    } catch (error) {
        demoStatus.textContent = 'Could not load the demo list.';
        console.error(error);
    }
}

const wasmOption = backend.querySelector<HTMLOptionElement>('[value="wasm"]')!;
wasmOption.disabled = typeof WebAssembly === 'undefined';
const configuredBackend = localStorage.getItem('jspspemu.cpuBackend');
if (configuredBackend === 'interpreter' || (configuredBackend === 'wasm' && !wasmOption.disabled)) {
    backend.value = configuredBackend;
}

const workersKey = 'jspspemu.workers';
const workersAvailable = globalThis.crossOriginIsolated === true && typeof Worker !== 'undefined' && typeof SharedArrayBuffer !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' && typeof element<HTMLCanvasElement>('canvas').transferControlToOffscreen === 'function';
const execution = selectPlayerExecution(workersAvailable, localStorage.getItem(workersKey),
    new URLSearchParams(location.search).get('ge'));
workers.checked = execution !== 'main';
workers.disabled = !workersAvailable;
workerStatus.textContent = !workersAvailable ? 'Separate workers require cross-origin isolation and browser support for worker rendering.' :
    execution === 'split-workers' ? 'CPU and GE run in separate workers.' :
    execution === 'renderer-worker' ? 'WebGPU rendering runs in a worker.' : 'CPU and GE run on the main thread.';
workers.addEventListener('change', () => {
    if (workers.checked) localStorage.removeItem(workersKey);
    else localStorage.setItem(workersKey, 'off');
    reloadForWorkers.hidden = workers.checked === (execution !== 'main');
});
reloadForWorkers.addEventListener('click', () => location.reload());

let initializing: Promise<PlayerController> | undefined;
async function initializeController() {
    if (controller) return controller;
    try {
        const args = [
            element<HTMLCanvasElement>('canvas'), element<HTMLCanvasElement>('webgpu_canvas'),
            touchControls, element('debug-overlay'), element<HTMLDialogElement>('psp-system-dialog'), screen,
        ] as const;
        initializing ??= execution === 'split-workers' ? Promise.resolve(new WorkerEmulatorController(...args)) :
            EmulatorController.create(...args, execution === 'renderer-worker');
        controller = await initializing;
        controller.onStateSlotsChanged = updateStateControls;
        return controller;
    } finally {
        initializing = undefined;
    }
}

function updateTouchControls() {
    touchControls.hidden = !playing || !touchEnabled;
    player.classList.toggle('has-touch-controls', !touchControls.hidden);
    touchToggle.disabled = !playing;
    touchToggle.setAttribute('aria-pressed', String(!touchControls.hidden));
    if (touchControls.hidden) controller?.clearTouchControls();
}

function updateStateControls() {
    saveStateButton.disabled = !playing || loading || changingState;
    stateSlot.disabled = saveStateButton.disabled;
    loadStateButton.disabled = saveStateButton.disabled || !controller?.hasStateInSlot(Number(stateSlot.value));
    for (const option of stateSlot.options) {
        const saved = playing && controller?.hasStateInSlot(Number(option.value));
        option.textContent = `Slot ${option.value}${saved ? ' (saved)' : ''}`;
    }
}

async function changeState(saving: boolean) {
    if (!controller || !playing || loading || changingState) return;
    const launch = launchSequence;
    const slot = Number(stateSlot.value);
    changingState = true;
    updateStateControls();
    status.dataset.state = 'loading';
    status.textContent = saving ? 'Saving state…' : 'Loading state…';
    try {
        if (saving) await controller.saveState(slot);
        else await controller.loadState(slot);
        if (launch === launchSequence) {
            status.dataset.state = 'playing';
            status.textContent = saving ? `State saved to slot ${slot}` : `State loaded from slot ${slot}`;
        }
    } catch (error) {
        if (launch === launchSequence) {
            status.dataset.state = 'state-error';
            status.textContent = error instanceof Error ? error.message : String(error);
        }
    } finally {
        changingState = false;
        updateStateControls();
    }
}

function setStatus(state: string, label: string, title: string, details: string) {
    status.dataset.state = state;
    status.textContent = label;
    screenTitle.textContent = title;
    description.textContent = details;
    message.hidden = state === 'playing';
}

function watchFrameRate(emulator?: PlayerController) {
    clearInterval(frameRateTimer);
    frameRate.hidden = true;
    if (!emulator) return;
    let frames = emulator.presentedFrames;
    let time = performance.now();
    frameRateTimer = window.setInterval(() => {
        const now = performance.now();
        const presented = emulator.presentedFrames;
        const count = presented - frames;
        const fps = Math.round(count * 1000 / (now - time));
        frameRate.hidden = document.hidden || (count === 0 && frameRate.hidden);
        frameRate.textContent = `${fps} FPS`;
        frames = presented;
        time = now;
    }, 1000);
}

function setDragging(active: boolean) {
    screen.classList.toggle('dragging', active);
    dropMessage.hidden = !active;
}

function urlGameName(url: URL) {
    const name = url.pathname.substring(url.pathname.lastIndexOf('/') + 1);
    try {
        return decodeURIComponent(name) || url.hostname;
    } catch {
        return name;
    }
}

function webUrl(value: string) {
    const url = new URL(value, document.baseURI);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('Enter an HTTP or HTTPS game URL.');
    }
    return url;
}

async function load(source: string | File) {
    if (loading || changingState) return;

    loading = true;
    launchSequence++;
    playing = false;
    watchFrameRate();
    share.disabled = true;
    choose.disabled = openUrl.disabled = backend.disabled = true;
    updateDemoButtons();
    updateTouchControls();
    updateStateControls();
    game.textContent = '480 × 272';
    game.removeAttribute('title');
    setStatus('loading', 'Loading', 'Loading game…', '');

    try {
        const url = typeof source === 'string' ? webUrl(source) : undefined;
        const emulator = await initializeController();
        emulator.showDeveloperTools(developerPanel.open);
        const title = await emulator.load(url?.href ?? source, backend.value as CpuBackend);
        const name = url ? urlGameName(url) : (source as File).name;
        game.textContent = title || name;
        game.title = game.textContent;
        playing = true;
        watchFrameRate(emulator);
        currentLaunch = source;
        const permalink = new URL(location.href);
        permalink.hash = typeof source === 'string' ? source : '';
        history.replaceState(null, '', permalink.href);
        share.disabled = !url;
        setStatus('playing', 'Running', '', '');
        screen.focus({ preventScroll: true });
    } catch (error) {
        controller?.stop();
        playing = false;
        currentLaunch = undefined;
        console.error(error);
        const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Check the file or use a server that allows cross-origin requests.';
        setStatus('error', 'Load failed', 'Could not load the game', detail);
    } finally {
        loading = false;
        updateDemoButtons();
        choose.disabled = openUrl.disabled = backend.disabled = false;
        updateTouchControls();
        updateStateControls();
    }
}

stateSlot.addEventListener('change', updateStateControls);
saveStateButton.addEventListener('click', () => void changeState(true));
loadStateButton.addEventListener('click', () => void changeState(false));
document.addEventListener('keydown', event => {
    if (!playing || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof HTMLElement && event.target !== stateSlot &&
        (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return;
    if (event.key !== 'F2' && event.key !== 'F3') return;
    event.preventDefault();
    if (!event.repeat) void changeState(event.key === 'F2');
});

choose.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void load(file);
});
element<HTMLFormElement>('url-form').addEventListener('submit', event => {
    event.preventDefault();
    void load(urlInput.value.trim());
});
demoSearch.addEventListener('input', filterDemos);
demoSearch.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !highlightedDemo) return;
    if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) highlightedDemo.button.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = visibleDemos.indexOf(highlightedDemo);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = visibleDemos[(index + step + visibleDemos.length) % visibleDemos.length];
        highlightDemo(next);

        const top = next.row.offsetTop;
        const bottom = top + next.row.offsetHeight;
        if (top < demoList.scrollTop) demoList.scrollTop = top;
        else if (bottom > demoList.scrollTop + demoList.clientHeight) demoList.scrollTop = bottom - demoList.clientHeight;
    }
});
void loadSampleCatalog();
backend.addEventListener('change', () => {
    localStorage.setItem('jspspemu.cpuBackend', backend.value);
    if (currentLaunch) void load(currentLaunch);
});

screen.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files') || loading) return;
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
});
screen.addEventListener('dragleave', event => {
    if (!screen.contains(event.relatedTarget as Node | null)) setDragging(false);
});
document.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
    setDragging(false);
    const file = event.dataTransfer?.files[0];
    if (file) {
        event.preventDefault();
        void load(file);
    }
});

touchToggle.addEventListener('click', () => {
    touchEnabled = !touchEnabled;
    updateTouchControls();
    screen.focus({ preventScroll: true });
});

// Keep a usable expanded player on browsers without element fullscreen (e.g. iPhone).
type FullscreenDocument = Document & {
    webkitFullscreenElement?: Element;
    webkitFullscreenEnabled?: boolean;
    webkitExitFullscreen?: () => void | Promise<void>;
};
type FullscreenPlayer = HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> };
const fullscreenDocument = document as FullscreenDocument;
const fullscreenPlayer = player as FullscreenPlayer;
let expanded = false;
let expandedScrollY = 0;

function nativeFullscreenElement() {
    return document.fullscreenElement || fullscreenDocument.webkitFullscreenElement;
}

function updateFullscreen() {
    const active = expanded || !!nativeFullscreenElement();
    const label = active ? 'Exit fullscreen' : 'Enter fullscreen';
    for (const button of [fullscreen, headerFullscreen]) {
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-pressed', String(active));
        button.title = label;
    }
    element('fullscreen-label').textContent = active ? 'Exit full screen' : 'Full screen';
    element('header-fullscreen-label').textContent = active ? 'Exit full screen' : 'Full screen';
}

function setExpanded(active: boolean) {
    if (active) expandedScrollY = window.scrollY;
    expanded = active;
    player.classList.toggle('is-expanded', active);
    document.body.classList.toggle('player-expanded', active);
    if (!active) window.scrollTo(0, expandedScrollY);
    updateFullscreen();
}

async function toggleFullscreen() {
    try {
        if (nativeFullscreenElement()) {
            if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
            else await fullscreenDocument.webkitExitFullscreen?.();
        } else if (expanded) {
            setExpanded(false);
        } else if (document.fullscreenEnabled && player.requestFullscreen) {
            await player.requestFullscreen();
        } else if (fullscreenDocument.webkitFullscreenEnabled && fullscreenPlayer.webkitRequestFullscreen) {
            await fullscreenPlayer.webkitRequestFullscreen();
        } else {
            setExpanded(true);
        }
    } catch (error) {
        // A denied native request should still offer an expanded game view.
        if (!nativeFullscreenElement()) setExpanded(true);
        console.error(error);
    }
    updateFullscreen();
    screen.focus({ preventScroll: true });
}
fullscreen.addEventListener('click', toggleFullscreen);
headerFullscreen.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreen);
document.addEventListener('webkitfullscreenchange', updateFullscreen);
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && expanded) {
        setExpanded(false);
        fullscreen.focus({ preventScroll: true });
    }
});
updateFullscreen();

element('show-controls').addEventListener('click', () => element<HTMLDialogElement>('controls-dialog').showModal());
developerToggle.addEventListener('click', async () => {
    if (developerPanel.open) {
        developerPanel.close();
        return;
    }
    developerPanel.show();
    developerToggle.setAttribute('aria-expanded', 'true');
    if (!controller) {
        try {
            await initializeController();
        } catch (error) {
            element('debug-overlay').textContent = error instanceof Error ? error.message : 'Unable to initialize developer tools.';
        }
    }
    controller?.showDeveloperTools(developerPanel.open);
});
developerPanel.addEventListener('close', () => {
    developerToggle.setAttribute('aria-expanded', 'false');
    controller?.showDeveloperTools(false);
});

share.addEventListener('click', () => {
    shareLink.value = location.href;
    shareStatus.textContent = '';
    shareDialog.showModal();
    shareLink.select();
});
element('copy-link').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(shareLink.value);
        shareStatus.textContent = 'Link copied.';
    } catch {
        shareLink.select();
        shareStatus.textContent = 'Copy the selected link.';
    }
});

const fragment = location.hash.slice(1);
if (fragment && !new URLSearchParams(fragment).has('access_token')) {
    void load(fragment);
}
