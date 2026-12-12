import './emu/global';
import './ui/player.css';
import { EmulatorController } from './emu/emulator_controller';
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
const game = element('player-game');
const fullscreen = element<HTMLButtonElement>('fullscreen');
const touchControls = element('touch-buttons');
const touchToggle = element<HTMLButtonElement>('toggle-touch');
const developerPanel = element('developer-tools');
const developerToggle = element<HTMLButtonElement>('show-developer-tools');
const choose = element<HTMLButtonElement>('choose-file');
const fileInput = element<HTMLInputElement>('load_file');
const urlInput = element<HTMLInputElement>('game-url');
const openUrl = element<HTMLButtonElement>('open-url');
const backend = element<HTMLSelectElement>('cpu-backend');
const demos = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-demo]'));
const sampleSelect = element<HTMLSelectElement>('sample-select');
const runSample = element<HTMLButtonElement>('run-sample');
const share = element<HTMLButtonElement>('show-share');
const shareDialog = element<HTMLDialogElement>('share-dialog');
const shareLink = element<HTMLInputElement>('share-link');
const shareStatus = element('share-status');

let touchEnabled = matchMedia('(pointer: coarse)').matches;
let loading = false;
let playing = false;
let controller: EmulatorController | undefined;
let currentLaunch: { source: string | File, demo?: HTMLButtonElement } | undefined;

function updateSampleControls() {
    sampleSelect.disabled = loading || sampleSelect.options.length === 1;
    runSample.disabled = sampleSelect.disabled || !sampleSelect.value;
}

async function loadSampleCatalog() {
    try {
        const response = await fetch('samples/index.json');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const samples: string[] = await response.json();
        for (const sample of samples) {
            const path = sample.split('/').map(encodeURIComponent).join('/');
            sampleSelect.add(new Option(sample, `samples/${path}`));
        }
        const selected = location.hash.slice(1);
        if (Array.from(sampleSelect.options).some(option => option.value === selected)) sampleSelect.value = selected;
        updateSampleControls();
    } catch (error) {
        const status = element('sample-error');
        status.textContent = 'Could not load the sample list.';
        status.hidden = false;
        console.error(error);
    }
}

const wasmOption = backend.querySelector<HTMLOptionElement>('[value="wasm"]')!;
wasmOption.disabled = typeof WebAssembly === 'undefined';
const configuredBackend = localStorage.getItem('jspspemu.cpuBackend');
if (configuredBackend === 'interpreter' || (configuredBackend === 'wasm' && !wasmOption.disabled)) {
    backend.value = configuredBackend;
}

function initializeController() {
    return controller ??= new EmulatorController(
        element<HTMLCanvasElement>('canvas'), element<HTMLCanvasElement>('webgl_canvas'),
        touchControls, element('debug-overlay'),
    );
}

function updateTouchControls() {
    touchControls.hidden = !playing || !touchEnabled;
    touchToggle.disabled = !playing;
    touchToggle.setAttribute('aria-pressed', String(!touchControls.hidden));
    if (touchControls.hidden) controller?.clearTouchControls();
}

function setStatus(state: string, label: string, title: string, details: string) {
    status.dataset.state = state;
    status.textContent = label;
    screenTitle.textContent = title;
    description.textContent = details;
    message.hidden = state === 'playing';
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

async function load(source: string | File, demo?: HTMLButtonElement) {
    if (loading) return;

    loading = true;
    updateSampleControls();
    playing = false;
    share.disabled = true;
    choose.disabled = openUrl.disabled = backend.disabled = true;
    for (const button of demos) {
        button.disabled = true;
        button.removeAttribute('aria-current');
    }
    updateTouchControls();
    game.textContent = '480 × 272';
    game.removeAttribute('title');
    setStatus('loading', 'Loading', 'Loading game…', '');

    try {
        const url = typeof source === 'string' ? webUrl(source) : undefined;
        const emulator = initializeController();
        emulator.showDeveloperTools(!developerPanel.hidden);
        const title = await emulator.load(url?.href ?? source, backend.value as CpuBackend);
        const name = url ? urlGameName(url) : (source as File).name;
        game.textContent = title || name;
        game.title = game.textContent;
        playing = true;
        currentLaunch = {source, demo};
        const permalink = new URL(location.href);
        permalink.hash = typeof source === 'string' ? source : '';
        history.replaceState(null, '', permalink.href);
        share.disabled = !url;
        demo?.setAttribute('aria-current', 'true');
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
        updateSampleControls();
        choose.disabled = openUrl.disabled = backend.disabled = false;
        for (const button of demos) button.disabled = false;
        updateTouchControls();
    }
}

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
for (const demo of demos) demo.addEventListener('click', () => void load(demo.dataset.demo!, demo));
sampleSelect.addEventListener('change', updateSampleControls);
element<HTMLFormElement>('sample-form').addEventListener('submit', event => {
    event.preventDefault();
    const sample = sampleSelect.value;
    if (sample) void load(sample, demos.find(demo => demo.dataset.demo === sample));
});
void loadSampleCatalog();
backend.addEventListener('change', () => {
    localStorage.setItem('jspspemu.cpuBackend', backend.value);
    if (currentLaunch) void load(currentLaunch.source, currentLaunch.demo);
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

fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener('click', async () => {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await player.requestFullscreen();
        screen.focus({ preventScroll: true });
    } catch (error) {
        console.error(error);
    }
});
document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.title = label;
});

element('show-controls').addEventListener('click', () => element<HTMLDialogElement>('controls-dialog').showModal());
developerToggle.addEventListener('click', () => {
    const visible = developerPanel.hidden;
    developerPanel.hidden = !visible;
    developerToggle.setAttribute('aria-expanded', String(visible));
    if (visible && !controller) {
        try {
            initializeController();
        } catch (error) {
            element('debug-overlay').textContent = error instanceof Error ? error.message : 'Unable to initialize developer tools.';
        }
    }
    controller?.showDeveloperTools(visible);
    if (visible) developerPanel.scrollIntoView({ block: 'nearest' });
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
    void load(fragment, demos.find(demo => demo.dataset.demo === fragment));
}
