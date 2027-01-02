import './emu/global';
import { NetManager } from './hle/manager/net';
import { InternetAdhoc } from './html5/adhoc';
import './ui/player.css';
import { saveStateSlots } from './emu/emulator';
import { discoverSharedGames, receiveSharedGame, sharedGameExtension, type SharedGameLaunch, type SharedGameListing } from './emu/game_sharing';
import { mac2string } from './global/utils';
import { EmulatorController } from './emu/emulator_controller';
import { WorkerEmulatorController } from './emu/worker_emulator_controller';
import { playerAssetUrl, playerRenderScale, playerServiceWorkerUrl, selectGeWorkerMode, selectPlayerExecution } from './emu/player_execution';
import type { CpuBackend } from './core/cpu/cpu_core';
import { globalReferenced } from './emu/global';

import { setupLanguage, pspLanguage, t } from './ui/locale';
import { setupMenu } from './ui/console_menu';
import { consoleNameKey, consoleNameLimit, loadConsoleName, normalizeConsoleName } from './ui/console_name';
import { paintWaves } from './ui/waves';
import { GameLibrary } from './ui/game_library';
import { setupGamePreview } from './ui/game_preview';
import { artworkFilter, artworkKey } from './ui/artwork_scaler';
import { setupMemoryStick } from './ui/memory_stick';
import { setupDropbox } from './ui/cloud';
import { setupPresentation, type Upscaler } from './ui/presentation';
import { AutomaticGraphics, automaticGraphicsSampleMs } from './ui/automatic_graphics';
import { captureConsoleScreenshot, samplePerformance, setConsoleLogLevel, type ConsoleLogLevel } from './ui/developer_console';
import { installDeveloperBridge } from './ui/developer_bridge';
import { Html5Camera } from './html5/Html5Camera';
import { Html5Microphone } from './html5/Html5Microphone';
import { Html5Geolocation } from './html5/Html5Geolocation';
import {touchButtons} from './html5/Html5Touch';
import {PspCtrlButtons} from './core/controller';
import { inputBindings, inputBindingsKey, physicalKey } from './html5/input_bindings';
import { bindingLabel, setupInputEditor } from './ui/input_editor';

globalReferenced();
inputBindings.restore(localStorage.getItem(inputBindingsKey));

declare const PLAYER_BUILD: {revision: string, date: string};
declare const PLAYER_EMBED_ORIGINS: readonly string[];
const build = typeof PLAYER_BUILD === 'undefined' ? {revision: playerAssetUrl('app.js').searchParams.get('v') || 'dev', date: ''} : PLAYER_BUILD;

if (window.isSecureContext && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register(playerServiceWorkerUrl(build.date), {updateViaCache: 'none'})
            .catch(error => console.warn('Offline player unavailable', error));
    }, {once: true});
}

function element<T extends HTMLElement = HTMLElement>(id: string) {
    return document.getElementById(id) as T;
}

const player = element('canvas_container');
const version = element('build-version');
version.title = [build.revision, build.date].filter(Boolean).join(' · ');
version.querySelector('span')!.textContent = build.revision === 'dev' ? 'dev' : '#' + build.revision.slice(0, 8);
const builtAt = version.querySelector('time')!;
if (build.date) {
    builtAt.dateTime = build.date;
    builtAt.textContent = build.date.slice(0, 16).replace('T', ' ');
}
const screen = element('player-screen');
const pspDialog = element<HTMLDialogElement>('psp-system-dialog');
const message = element('screen-message');
const dropMessage = element('drop-message');
const screenTitle = element('screen-title');
const description = element('screen-description');
const status = element('player-status');
const frameRate = element<HTMLButtonElement>('frame-rate');
const frameRateValue = element('frame-rate-value');
const fastForward = element<HTMLButtonElement>('fast-forward');
const game = element('player-game');
const fullscreen = element<HTMLButtonElement>('fullscreen');
const stateSlot = element<HTMLSelectElement>('save-state-slot');
const saveStateButton = element<HTMLButtonElement>('save-state');
const loadStateButton = element<HTMLButtonElement>('load-state');
const showStates = element<HTMLButtonElement>('show-states');
const currentSlot = element('current-slot');
const quickSave = element<HTMLButtonElement>('quick-save');
const quickLoad = element<HTMLButtonElement>('quick-load');
const touchControls = element('touch-buttons');
for (const name of ['selectstart', 'contextmenu']) {
    player.addEventListener(name, event => {
        const target = event.target;
        const node = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
        if (node?.closest('button, .touch-controls')) event.preventDefault();
    });
}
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
const geWorker = element<HTMLSelectElement>('ge-worker');
const geWorkerButton = element<HTMLButtonElement>('show-ge-worker');
const demoSearch = element<HTMLInputElement>('demo-search');
const demoList = element<HTMLUListElement>('demo-list');
const demoStatus = element('demo-status');
const share = element<HTMLButtonElement>('show-share');
const shareDialog = element<HTMLDialogElement>('share-dialog');
const shareLink = element<HTMLInputElement>('share-link');
const shareStatus = element('share-status');

for (const slot of saveStateSlots) stateSlot.add(new Option(`Slot ${slot}`, String(slot)));

const touchPreference = localStorage.getItem('jspspemu.touch');
let consoleName = loadConsoleName(localStorage);
const coarsePointer = matchMedia('(pointer: coarse)').matches;
const renderScaleKey = 'jspspemu.renderScale';
const resolution = element<HTMLSelectElement>('render-scale');
const automaticGraphics = new AutomaticGraphics();
const automaticRendering = () => localStorage.getItem(renderScaleKey) === 'auto';
const renderScale = () => automaticRendering() ? automaticGraphics.quality.scale :
    playerRenderScale(localStorage.getItem(renderScaleKey), coarsePointer);
document.addEventListener('visibilitychange', () => automaticGraphics.suspend());
// Some Home Screen versions of Safari deduct the status bar from a viewport
// that already starts underneath it. Limit the correction to full-width apps.
if ((navigator as Navigator & {standalone?: boolean}).standalone) {
    const fitScreen = () => {
        const {width, height} = window.screen;
        if (window.innerWidth === width && height > width) {
            document.documentElement.style.setProperty('--screen-height', height + 'px');
        } else document.documentElement.style.removeProperty('--screen-height');
    };
    window.addEventListener('resize', fitScreen);
    fitScreen();
}
// Mobile Safari can ignore viewport zoom limits. Cancel its magnification gesture
// without consuming individual contacts used by the virtual pad or scrolling lists.
if (navigator.maxTouchPoints > 0) {
    for (const name of ['gesturestart', 'gesturechange']) {
        document.addEventListener(name, event => event.preventDefault(), {passive: false});
    }
}
let touchEnabled = touchPreference === null ? matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0 : touchPreference === 'on';
const autoHideTouchControls = /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let usingPhysicalControls = false;
let loading = false;
let playing = false;
type PlayerController = EmulatorController | WorkerEmulatorController;
let controller: PlayerController | undefined;
let currentLaunch: string | File | undefined;
let currentSharedGame: SharedGameLaunch | undefined;
let launchSequence = 0;
let changingState = false;
let frameRateTimer: number | undefined;
let automaticGraphicsTimer: number | undefined;
let debugLogLevel: ConsoleLogLevel | undefined;
let gameSharingReceiver: AbortController | undefined;


const launcher = element('launcher');
const resume = element('resume');
const receiveGame = element<HTMLButtonElement>('receive-game');
const powerSwitch = element<HTMLButtonElement>('power-switch');
const closeGame = element<HTMLButtonElement>('close-game');
const refreshPlayer = element<HTMLButtonElement>('refresh-player');
async function fetchLatestPlayer() {
    const latest = await fetch(new URL('./', document.baseURI), {
        cache: 'reload', headers: {'X-jspspemu-Refresh': '1'},
    });
    if (!latest.ok || !(await latest.text()).includes('src="app.js')) throw new Error('Missing player');
}
refreshPlayer.onclick = async () => {
    if (playing || loading) return notice(t('Cierra el juego antes de actualizar.'), true);
    refreshPlayer.disabled = true;
    notice(t('Actualizando…'));
    try {
        await fetchLatestPlayer();
        if (playing || loading) return notice(t('Cierra el juego antes de actualizar.'), true);
        location.reload();
    } catch {
        notice(t('No se pudo actualizar. Comprueba la conexión.'), true);
    } finally {
        refreshPlayer.disabled = false;
    }
};
const homeTitle = document.title;
const dialog = (id: string) => element<HTMLDialogElement>(id);
const states = dialog('state-dialog');
const controlsDialog = dialog('controls-dialog');
const inputEditor = setupInputEditor(controlsDialog, updateStateControls);
let heldQuickSave = false, heldQuickLoad = false;
const library = new GameLibrary();
const cameraButton = element<HTMLButtonElement>('usb-camera');
const microphoneButton = element<HTMLButtonElement>('usb-microphone');
const camera = new Html5Camera(input => controller?.sendCamera(input), updateCamera,
    () => notice(t('No se pudo abrir la cámara. Comprueba los permisos del navegador.'), true));
const microphone = new Html5Microphone(input => controller?.sendMicrophone(input), updateMicrophone,
    () => notice(t('No se pudo abrir el micrófono. Comprueba los permisos del navegador.'), true));
const geolocation = new Html5Geolocation(input => controller?.sendGps(input));
function updatePeripheralButton(button: HTMLButtonElement, available: boolean, active: boolean, label: string) {
    button.hidden = !available;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(active));
    button.querySelector('span')!.textContent = label;
}
function updateCamera() {
    updatePeripheralButton(cameraButton, camera.available, camera.active, t(camera.active ? 'Desconectar cámara' : 'Conectar cámara'));
}
function updateMicrophone() {
    updatePeripheralButton(microphoneButton, microphone.available, microphone.active,
        t(microphone.active ? 'Desconectar micrófono' : 'Conectar micrófono'));
}
cameraButton.addEventListener('click', event => {
    if (!event.isTrusted || !playing || !launcher.hidden) return;
    void camera.toggle();
    focusPlayer();
});
microphoneButton.addEventListener('click', event => {
    if (!event.isTrusted || !playing || !launcher.hidden) return;
    void microphone.toggle();
    focusPlayer();
});
setupLanguage(player, language => {
    updateCamera();
    updateMicrophone();
    controller?.setLanguage(language);
    syncSettings();
    updateStateControls();
    updateTouchControls();
    updateFullscreen();
    clock();
    if (demos.length) demoStatus.textContent = t('No hay coincidencias.');
    element('install-back').textContent = t('Volver');
    for (const row of element('installed-games').querySelectorAll('li')) {
        const name = row.querySelector('button')!.title;
        row.querySelector('.remove-game')!.setAttribute('aria-label', t('Eliminar juego') + ' · ' + name);
    }
    window.dispatchEvent(new Event('launcher-language'));
});
const menu = setupMenu(() => { if (playing) showHome(true); }, () => {
    if (playing) showHome(false);
    else menu.select(0);
}, autoHideTouchControls ? () => setPhysicalControls(true) : undefined, pad => {
    const capturing = inputEditor.pollGamepad(pad);
    const save = pad !== undefined && (inputBindings.gamepadInputs.get('quickSave')?.(pad) ?? 0) > .55;
    const load = pad !== undefined && (inputBindings.gamepadInputs.get('quickLoad')?.(pad) ?? 0) > .55;
    if ((save || load) && !capturing && document.hasFocus() && canUseGameShortcuts()) {
        if (save && !heldQuickSave) quickSave.click();
        else if (load && !heldQuickLoad) quickLoad.click();
    }
    heldQuickSave = save;
    heldQuickLoad = load;
    return capturing;
});
if (autoHideTouchControls) {
    document.addEventListener('keydown', event => {
        if (event.repeat || event.isComposing || (event.target instanceof HTMLElement &&
            (event.target.isContentEditable || event.target.closest('input, textarea, select')))) return;
        setPhysicalControls(true);
    }, true);
}
const showWaves = paintWaves(document.querySelector('#waves')!, document.querySelector('#glints')!);
setupGamePreview(library, launcher);
function clock() {
    element('clock').textContent = new Date().toLocaleTimeString(document.documentElement.lang, {hour:'2-digit', minute:'2-digit'});
}
clock();
setInterval(clock, 10000);

let idleTimer: number;
function wakeBar() {
    player.classList.remove('idle');
    clearTimeout(idleTimer);
    if (playing && launcher.hidden) idleTimer = window.setTimeout(() => player.classList.add('idle'), 2700);
}
function setFastForward(enabled: boolean) {
    if (fastForward.getAttribute('aria-pressed') === String(enabled)) return;
    automaticGraphics.suspend();
    controller?.setFastForward(enabled);
    fastForward.setAttribute('aria-pressed', String(enabled));
}
fastForward.onclick = () => {
    if (!playing || !launcher.hidden) return;
    setFastForward(fastForward.getAttribute('aria-pressed') !== 'true');
    focusPlayer();
    wakeBar();
};
frameRate.onclick = () => {
    if (!playing || !launcher.hidden) return;
    frameRate.setAttribute('aria-pressed', String(frameRate.getAttribute('aria-pressed') !== 'true'));
    focusPlayer();
    wakeBar();
};
function showHome(home: boolean) {
    automaticGraphics.suspend();
    if (home || !playing) setFastForward(false);
    geolocation.setPaused(home);
    if (home) {
        camera.stop();
        microphone.stop();
    }
    player.classList.toggle('home', home);
    player.classList.toggle('playing', playing && !home);
    launcher.hidden = !home;
    showWaves(home);
    screen.inert = home;
    resume.hidden = !playing;
    powerSwitch.hidden = !playing;
    closeGame.hidden = !playing;
    element('resume-title').textContent = game.textContent;
    controller?.setMenuOpen(home);
    if (playing) controller?.setPaused(home);
    updateTouchControls();
    wakeBar();
    if (home) {
        menu.select(0, false);
        if (playing) menu.highlight(resume, true);
    } else focusPlayer();
}
function focusPlayer() {
    if (playing && launcher.hidden && !controller?.focusSystemDialog()) screen.focus({preventScroll: true});
}
element('home-button').onclick = () => showHome(true);
element('back-home').onclick = () => {
    message.hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
    showHome(true);
};
resume.onclick = () => showHome(false);
powerSwitch.onclick = () => {
    if (!playing || changingState) return;
    controller?.pressPowerSwitch();
    showHome(false);
};
if (closeGame) closeGame.onclick = async () => {
    if (!playing || changingState || !await confirmAction(t('Cerrar juego actual'), t('Se perderá el progreso que no hayas guardado.'))) return;
    controller?.stop();
    returnToLauncher();
};

function returnToLauncher() {
    launchSequence++;
    changingState = false;
    states.close();
    shareDialog.close();
    currentLaunch = undefined;
    currentSharedGame = undefined;
    playing = false;
    watchFrameRate();
    game.textContent = '';
    game.removeAttribute('title');
    status.hidden = true;
    share.disabled = true;
    document.title = homeTitle;
    document.getElementById('dynamic-favicon')?.remove();
    history.replaceState(null, '', location.pathname + location.search);
    updateStateControls();
    updateDemoButtons();
    showHome(true);
    menu.highlight(choose, true);
}
player.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') wakeBar(); });
player.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') setPhysicalControls(false);
    if (!touchControls.contains(e.target as Node)) wakeBar();
});
function openPlayerDialog(modal: HTMLDialogElement) {
    controller?.setMenuOpen(true);
    controller?.clearTouchControls();
    modal.showModal();
}
showStates.onclick = () => {
    openPlayerDialog(states);
    void dropbox.check();
};
for (const modal of [states, shareDialog]) {
    modal.onclose = () => { controller?.setMenuOpen(!launcher.hidden); focusPlayer(); wakeBar(); };
}
function notice(text: string, error = false) {
    status.dataset.state = error ? 'error' : 'ok';
    status.textContent = text;
    status.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => status.hidden = true, error ? 6400 : 2700);
}
let noticeTimer: number;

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
    if (demo && !element('demos').hidden) menu.highlight(demo.button, false);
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
    demoStatus.textContent = demos.length ? t('No hay coincidencias.') : t('No hay demos disponibles.');
    demoList.scrollTop = 0;
    highlightDemo(visibleDemos[0]);
}

async function loadSampleCatalog() {
    try {
        const response = await fetch(playerAssetUrl('samples/index.json'));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const samples: string[] = await response.json();
        const template = element<HTMLTemplateElement>('demo-row');
        demos = samples.map(name => {
            const url = `samples/${name.split('/').map(encodeURIComponent).join('/')}`;
            const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
            const button = row.querySelector('button')!;
            row.querySelector('.demo-name')!.textContent = name;
            button.addEventListener('focus', () => highlightDemo(demos.find(d => d.button === button)));
            button.addEventListener('click', () => void load(url));
            return { name, url, row, button };
        });
        demoList.append(...demos.map(demo => demo.row));
        demoSearch.disabled = demos.length === 0;
        updateDemoButtons();
        filterDemos();
    } catch (error) {
        demoStatus.textContent = t('No se pudo cargar el catálogo.');
        console.error(error);
    }
}

const wasmOption = backend.querySelector<HTMLOptionElement>('[value="wasm"]')!;
wasmOption.disabled = typeof WebAssembly === 'undefined';
const configuredBackend = localStorage.getItem('jspspemu.cpuBackend');
if (configuredBackend === 'interpreter' || (configuredBackend === 'wasm' && !wasmOption.disabled)) {
    backend.value = configuredBackend;
}

// Keep WebRTC on Window regardless of the selected CPU execution mode.
const internetAdhoc = new URLSearchParams(location.search).get('adhoc') !== 'ws';
if (internetAdhoc) NetManager.adhocFactory = endpoint => new InternetAdhoc(endpoint);
if (typeof RTCPeerConnection !== 'undefined' && typeof globalThis.crypto !== 'undefined') {
    NetManager.gameSharingFactory = endpoint => new InternetAdhoc(endpoint);
}
receiveGame.hidden = !NetManager.gameSharingFactory;
const adhocTransport = element<HTMLSelectElement>('adhoc-transport');
const applyAdhoc = element<HTMLButtonElement>('reload-for-adhoc');
adhocTransport.value = internetAdhoc ? 'p2p' : 'ws';
adhocTransport.onchange = () => applyAdhoc.hidden = (adhocTransport.value === 'p2p') === internetAdhoc;
applyAdhoc.onclick = async () => {
    if (playing && !await confirmAction(t('Cerrar juego actual'), t('Se perderá el progreso que no hayas guardado.'))) return;
    const url = new URL(location.href);
    if (adhocTransport.value === 'ws') url.searchParams.set('adhoc', 'ws');
    else url.searchParams.delete('adhoc');
    location.assign(url);
};
const workersKey = 'jspspemu.workers';
const geWorkerKey = 'jspspemu.geWorker';
const workersAvailable = globalThis.crossOriginIsolated === true && typeof Worker !== 'undefined' && typeof SharedArrayBuffer !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' && typeof element<HTMLCanvasElement>('canvas').transferControlToOffscreen === 'function';
const gePreference = new URLSearchParams(location.search).get('ge');
const execution = selectPlayerExecution(workersAvailable, localStorage.getItem(workersKey), gePreference);
const canSelectGeWorker = execution === 'split-workers' || execution === 'unified-worker';
geWorker.value = selectGeWorkerMode(gePreference, localStorage.getItem(geWorkerKey));
geWorkerButton.hidden = !canSelectGeWorker;
workers.checked = execution !== 'main';
workers.disabled = !workersAvailable;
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
            touchControls, element('debug-overlay'), pspDialog,
        ] as const;
        initializing ??= canSelectGeWorker
            ? Promise.resolve(new WorkerEmulatorController(...args)) :
            EmulatorController.create(...args, execution === 'renderer-worker');
        controller = await initializing;
        if (controller instanceof WorkerEmulatorController) {
            controller.onSessionFailed = () => { if (playing) returnToLauncher(); };
            if (debugLogLevel) controller.setDebugLogLevel(debugLogLevel);
        }
        controller.onStandby = () => {
            message.hidden = true;
            returnToLauncher();
        };
        controller.onGuestBreakpoint = hit => {
            if (playing) showHome(true);
            console.info('JSPspEmu breakpoint', '0x' + hit.pc.toString(16), hit);
        };
        controller.onCameraRequest = request => camera.configure(request);
        controller.onMicrophoneRequest = token => microphone.configure(token);
        controller.onGpsRequest = token => geolocation.configure(token);
        presentation.attach(controller, renderScale());
        controller.onStateSlotsChanged = updateStateControls;
        return controller;
    } finally {
        initializing = undefined;
    }
}

function setPhysicalControls(active: boolean) {
    if (usingPhysicalControls === active) return;
    usingPhysicalControls = active;
    updateTouchControls();
}

function updateTouchControls() {
    touchControls.hidden = !playing || !launcher.hidden || !touchEnabled || usingPhysicalControls;
    player.classList.toggle('has-touch-controls', !touchControls.hidden);
    touchToggle.setAttribute('aria-pressed', String(touchEnabled));
    element('touch-state').textContent = touchEnabled ? t('Activados') : t('Desactivados');
    if (touchControls.hidden) controller?.clearTouchControls();
}
function updateStateControls() {
    closeGame.disabled = changingState;
    backend.disabled = element<HTMLButtonElement>('show-backend').disabled = loading || changingState;
    geWorker.disabled = geWorkerButton.disabled = !canSelectGeWorker || loading || changingState;
    receiveGame.hidden = !NetManager.gameSharingFactory;
    receiveGame.disabled = loading || changingState;
    const busy = !playing || loading || changingState;
    showStates.disabled = stateSlot.disabled = busy;
    saveStateButton.disabled = quickSave.disabled = busy;
    loadStateButton.disabled = quickLoad.disabled = busy || !controller?.hasStateInSlot(Number(stateSlot.value));
    currentSlot.textContent = stateSlot.value;
    const slotLabel = t('Ranura de guardado') + ' ' + stateSlot.value;
    for (const [button, picker, action, id] of [[quickSave, saveStateButton, 'Guardar estado', 'quickSave'],
        [quickLoad, loadStateButton, 'Cargar estado', 'quickLoad']] as const) {
        const label = t(action) + ' · ' + slotLabel;
        const key = inputBindings.get('keyboard', id), pad = inputBindings.get('gamepad', id);
        const shortcuts = [key && bindingLabel('keyboard', key), pad && bindingLabel('gamepad', pad)].filter(Boolean);
        for (const control of [button, picker]) {
            if (key) control.setAttribute('aria-keyshortcuts', key.replace(/^(Key|Digit)(?=.$)/, ''));
            else control.removeAttribute('aria-keyshortcuts');
        }
        const hint = picker.querySelector('kbd')!;
        hint.hidden = !shortcuts.length;
        hint.textContent = shortcuts.join(' / ');
        button.setAttribute('aria-label', label);
        button.title = label + (shortcuts.length ? ' (' + shortcuts.join(' / ') + ')' : '');
    }
    for (const option of stateSlot.options) {
        const saved = playing && controller?.hasStateInSlot(Number(option.value));
        option.textContent = t('Ranura de guardado') + ' ' + option.value + (saved ? ' · ' + t('guardado') : '');
    }
}

async function changeState(saving: boolean) {
    if (!controller || !playing || loading || changingState) return;
    const launch = launchSequence;
    const slot = Number(stateSlot.value);
    changingState = true;
    automaticGraphics.suspend();
    updateStateControls();
    states.close();
    notice(saving ? t('Guardando…') : t('Cargando…'));
    try {
        if (saving) await controller.saveState(slot);
        else {
            await dropbox.check();
            if (launch !== launchSequence) return;
            await controller.loadState(slot);
        }
        if (launch === launchSequence) {
            if (saving && dropbox.warning) notice(dropbox.warning, true);
            else notice(t(saving ? 'Estado guardado en la ranura' : 'Estado cargado de la ranura') + ' ' + slot);
        }
    } catch (error) {
        if (launch === launchSequence) {
            notice(error instanceof Error ? error.message : String(error), true);
        }
    } finally {
        if (launch === launchSequence) {
            changingState = false;
            updateStateControls();
        }
    }
}

function watchFrameRate(emulator?: PlayerController) {
    clearInterval(frameRateTimer);
    clearInterval(automaticGraphicsTimer);
    frameRate.hidden = true;
    if (!emulator) return;
    automaticGraphicsTimer = window.setInterval(() => {
        if (!automaticRendering()) return;
        const activity = emulator.displayActivity;
        if (!activity || document.hidden || !launcher.hidden || pspDialog.open || changingState ||
            fastForward.getAttribute('aria-pressed') === 'true') {
            automaticGraphics.suspend();
        } else if (automaticGraphics.sample(performance.now(), emulator.presentedFrames, activity, presentation.isFsrActive(renderScale()))) {
            applyRenderQuality();
        }
    }, automaticGraphicsSampleMs);
    let frames = emulator.presentedFrames;
    let generated = emulator.generatedFrames;
    let time = performance.now();
    frameRateTimer = window.setInterval(() => {
        const now = performance.now();
        const presented = emulator.presentedFrames;
        const count = presented - frames;
        const fps = Math.round(count * 1000 / (now - time));
        frameRate.hidden = document.hidden || (count === 0 && frameRate.hidden);
        const extra = emulator.generatedFrames;
        const added = Math.round((extra - generated) * 1000 / (now - time));
        frameRateValue.textContent = added > 0 ? `${fps} FPS + ${added} ${t('interpolados')}` : `${fps} FPS`;
        generated = extra;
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
        throw new Error(t('Escribe una dirección HTTP o HTTPS.'));
    }
    return url;
}

async function load(source: string | File, sharedReception?: AbortSignal, sharedGame?: SharedGameLaunch, resumeState?: ArrayBuffer,
                    profileShaders = false) {
    if (loading || changingState) return;
    if (gameSharingReceiver?.signal !== sharedReception) gameSharingReceiver?.abort();

    loading = true;
    const sequence = ++launchSequence;
    playing = false;
    watchFrameRate();
    share.disabled = true;
    choose.disabled = openUrl.disabled = backend.disabled = true;
    updateDemoButtons();
    updateTouchControls();
    updateStateControls();
    game.textContent = '';
    game.removeAttribute('title');
    showHome(false);
    message.hidden = false;
    status.hidden = true;
    screenTitle.textContent = t('Cargando juego…');
    description.textContent = '';
    element('back-home').hidden = true;

    try {
        const url = typeof source === 'string' ? webUrl(source) : undefined;
        if (automaticRendering()) {
            automaticGraphics.reset();
            applyRenderQuality();
        }
        const emulator = await initializeController();
        emulator.setLanguage(pspLanguage());
        emulator.setNickname(consoleName);
        emulator.showDeveloperTools(developerPanel.open);
        if (emulator instanceof WorkerEmulatorController) emulator.setGeWorkerMode(selectGeWorkerMode(geWorker.value, null));
        const title = await emulator.load(url?.href ?? source, backend.value as CpuBackend, await dropbox.mount(), sharedGame,
            resumeState, profileShaders);
        if (sequence !== launchSequence) return;
        const name = url ? urlGameName(url) : (source as File).name;
        game.textContent = title || name;
        game.title = game.textContent;
        playing = true;
        watchFrameRate(emulator);
        currentLaunch = source;
        currentSharedGame = sharedGame;
        const permalink = new URL(location.href);
        permalink.hash = typeof source === 'string' ? source : '';
        history.replaceState(null, '', permalink.href);
        share.disabled = !url;
        message.hidden = true;
        showHome(false);
        return true;
    } catch (error) {
        if (sequence !== launchSequence) return;
        controller?.stop();
        playing = false;
        currentLaunch = undefined;
        currentSharedGame = undefined;
        console.error(error);
        const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Check the file or use a server that allows cross-origin requests.';
        screenTitle.textContent = t('No se pudo cargar el juego');
        description.textContent = detail;
        element('back-home').hidden = false;
        element('back-home').focus();
    } finally {
        loading = false;
        updateDemoButtons();
        choose.disabled = openUrl.disabled = backend.disabled = false;
        updateTouchControls();
        updateStateControls();
    }
}

stateSlot.addEventListener('change', updateStateControls);
for (const button of [saveStateButton, quickSave]) button.addEventListener('click', () => void changeState(true));
for (const button of [loadStateButton, quickLoad]) button.addEventListener('click', () => void changeState(false));
function canUseGameShortcuts() {
    return playing && launcher.hidden && !document.querySelector('dialog:modal');
}
document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (document.querySelector('dialog:modal')) return;
    if (event.target instanceof HTMLElement && event.target !== stateSlot && !pspDialog.contains(event.target) &&
        (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return;
    const mapped = inputBindings.keyboardAction(physicalKey(event));
    if (mapped === 'quickSave' || mapped === 'quickLoad' || mapped === 'home') {
        if (!canUseGameShortcuts()) return;
        event.preventDefault();
        if (event.repeat) return;
        if (mapped === 'home') showHome(true);
        else (mapped === 'quickSave' ? quickSave : quickLoad).click();
        return;
    }
    if (event.key === 'F4') {
        event.preventDefault();
        if (event.repeat) return;
        element<HTMLButtonElement>('toggle-interpolation').click();
        notice(t('Interpolación 2×') + ' · ' + element('interpolation-state').textContent);
        return;
    }
    if (event.key === 'F6') {
        event.preventDefault();
        if (!event.repeat) {
            const scale = renderScale();
            const next = [1, 2, 4].find(value => value > scale) ?? 1;
            applyRenderScale(next);
            notice(t('Escala de renderizado') + ' · ' + next + '×');
        }
        return;
    }
    if (event.key === 'F10') {
        event.preventDefault();
        if (!event.repeat) element<HTMLButtonElement>('toggle-graphics-profile').click();
        return;
    }
    if (event.key === 'F9') {
        event.preventDefault();
        if (!event.repeat && !automaticRendering()) {
            const enabled = presentation.toggleFsr();
            notice('FSR 1 · ' + (enabled ? t('Más de 1080p, hasta 4K') : t('Desactivado')));
        }
        return;
    }
    if (event.key === 'F8') {
        event.preventDefault();
        if (event.repeat || automaticRendering()) return;
        element<HTMLButtonElement>('toggle-fxaa').click();
        notice('FXAA · ' + element('fxaa-state').textContent);
        return;
    }
});

choose.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void load(file);
});
const urlDialog = dialog('url-dialog');
const installDialog = dialog('install');
const installFile = element<HTMLInputElement>('install-file');
let installing = false;
let download: AbortController | undefined;
function showUrl(install: boolean) {
    installing = install;
    element('url-dialog-heading').textContent = install ? t('Instalar desde URL') : t('Cargar desde URL');
    element('url-hint').textContent = install ? t('Descarga el juego completo en este navegador.') :
        t('Para jugar en streaming, el servidor debe permitir solicitudes por rangos y acceso desde este sitio.');
    openUrl.textContent = install ? t('Instalar') : t('Cargar');
    urlDialog.showModal();
    urlInput.focus();
}

function confirmAction(title: string, text: string) {
    const modal = dialog('confirm-action');
    element('confirm-action-heading').textContent = title;
    element('confirm-text').textContent = text;
    return new Promise<boolean>(resolve => {
        modal.onclose = () => resolve(modal.returnValue === 'ok');
        modal.returnValue = '';
        element('confirm-yes').onclick = () => modal.close('ok');
        modal.showModal();
        element('confirm-no').focus();
    });
}

const gameSharingDialog = dialog('game-sharing-dialog');
const gameSharingList = element('game-sharing-list');
const gameSharingSearch = element('game-sharing-search');
const gameSharingResults = element('game-sharing-results');
const gameSharingTransfer = element('game-sharing-transfer');
const gameSharingStatus = element('game-sharing-transfer-status');
const gameSharingProgress = element<HTMLProgressElement>('game-sharing-transfer-progress');
const gameSharingPercent = element('game-sharing-transfer-percent');
const gameSharingCancel = gameSharingDialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
let stopGameSharingDiscovery: (() => void) | undefined;

function closeGameSharingDiscovery() {
    stopGameSharingDiscovery?.();
    stopGameSharingDiscovery = undefined;
}

gameSharingDialog.addEventListener('close', () => {
    if (gameSharingDialog.open) return;
    closeGameSharingDiscovery();
    gameSharingReceiver?.abort();
});
gameSharingDialog.addEventListener('cancel', event => { if (gameSharingCancel.disabled) event.preventDefault(); });

receiveGame.onclick = async () => {
    if (gameSharingReceiver) return gameSharingReceiver.abort();
    const factory = NetManager.gameSharingFactory;
    if (!factory || loading || changingState || gameSharingDialog.open) return;
    if (playing) {
        if (!await confirmAction(t('Cerrar juego actual'), t('Se perderá el progreso que no hayas guardado.'))) return;
        controller?.stop();
        returnToLauncher();
        menu.select(2, false);
    }
    closeGameSharingDiscovery();
    gameSharingList.replaceChildren();
    gameSharingSearch.hidden = false;
    gameSharingResults.hidden = true;
    gameSharingTransfer.hidden = true;
    gameSharingDialog.showModal();
    const rows = new Map<string, {item: HTMLLIElement; title: HTMLElement; player: HTMLElement; listing: SharedGameListing}>();
    stopGameSharingDiscovery = discoverSharedGames(factory, listings => {
        const visible = new Set<string>();
        for (const listing of listings) {
            const key = mac2string(listing.bssid);
            visible.add(key);
            let row = rows.get(key);
            if (!row) {
                const item = document.createElement('li');
                const button = document.createElement('button');
                const title = document.createElement('bdi');
                const player = document.createElement('bdi');
                button.type = 'button';
                button.className = 'button';
                button.append(title, player);
                item.append(button);
                row = {item, title, player, listing};
                const selection = row;
                button.onclick = () => void acceptSharedGame(selection.listing);
                rows.set(key, row);
                gameSharingList.append(item);
            }
            row.listing = listing;
            if (row.title.textContent !== listing.gameSharing.title) row.title.textContent = listing.gameSharing.title;
            if (row.player.textContent !== listing.gameSharing.player) row.player.textContent = listing.gameSharing.player;
        }
        for (const [key, row] of rows) if (!visible.has(key)) {
            row.item.remove();
            rows.delete(key);
        }
        gameSharingSearch.hidden = rows.size > 0;
        gameSharingResults.hidden = !rows.size;
    });
};

async function acceptSharedGame(listing: SharedGameListing) {
    const factory = NetManager.gameSharingFactory;
    if (!factory || playing || loading || gameSharingReceiver) return;
    closeGameSharingDiscovery();
    gameSharingResults.hidden = true;
    gameSharingTransfer.hidden = false;
    gameSharingStatus.textContent = t('Esperando un juego compartido…');
    gameSharingProgress.removeAttribute('value');
    gameSharingPercent.textContent = '';
    gameSharingCancel.focus();
    const reception = gameSharingReceiver = new AbortController();
    receiveGame.setAttribute('aria-pressed', 'true');
    try {
        const received = await receiveSharedGame(factory, listing, consoleName, reception.signal, async (name, data, launch) => {
            gameSharingCancel.disabled = true;
            gameSharingStatus.textContent = t('Cargando juego…');
            const filename = name.replace(/[^\w-]/g, '_') + '.' + sharedGameExtension(data);
            return await load(new File([data], filename), reception.signal, launch) === true;
        }, (bytes, total) => {
            if (!gameSharingProgress.hasAttribute('value')) gameSharingStatus.textContent = t('Recibiendo el juego compartido…');
            const percent = Math.floor(bytes * 100 / total);
            if (percent === gameSharingProgress.value && gameSharingProgress.hasAttribute('value')) return;
            gameSharingProgress.value = percent;
            gameSharingPercent.textContent = `${percent}%`;
        });
        if (!received && !reception.signal.aborted) notice(t('No se recibió ningún juego.'), true);
    } catch (error) {
        console.error(error);
        notice(t('No se recibió ningún juego.'), true);
    } finally {
        gameSharingReceiver = undefined;
        gameSharingCancel.disabled = false;
        gameSharingDialog.close();
        receiveGame.setAttribute('aria-pressed', 'false');
    }
}
window.addEventListener('pagehide', () => {
    gameSharingDialog.close();
    closeGameSharingDiscovery();
    gameSharingReceiver?.abort();
});

const explain = (error: unknown) => t(error instanceof Error ? error.message : String(error));

async function refreshLibrary(focusName?: string) {
    const list = element('installed-games');
    const template = element<HTMLTemplateElement>('installed-row');
    try {
        const games = await library.names();
        list.replaceChildren();
        const rows = new Map<string, HTMLButtonElement>();
        for (const name of games) {
            const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
            const launch = row.querySelector('button')!;
            launch.title = name;
            row.querySelector('.game-name')!.textContent = name;
            launch.onclick = async () => {
                try { await load(await library.open(name)); }
                catch (error) { notice(explain(error), true); }
            };
            const remove = row.querySelector<HTMLButtonElement>('.remove-game')!;
            remove.setAttribute('aria-label', t('Eliminar juego') + ' · ' + name);
            remove.onclick = async () => {
                if (!await confirmAction(t('Eliminar juego'), t('Se borrará la copia local de {name}. Conservarás tus partidas.').replace('{name}', () => name))) return;
                try {
                    await library.remove(name);
                    const next = row.nextElementSibling ?? row.previousElementSibling;
                    row.remove();
                    menu.highlight(next?.querySelector('button') ?? element('show-url'), true);
                } catch (error) { notice(explain(error), true); }
            };
            list.append(row);
            rows.set(name, launch);
            if (focusName === name) menu.highlight(launch, true);
        }
        // Make the whole list navigable while older installs are indexed.
        for (const [name, launch] of rows) {
            if (!list.contains(launch)) continue;
            const info = await library.info(name).catch(() => undefined);
            if (!info) continue;
            const {title, icon} = info;
            if (title) launch.querySelector('.game-name')!.textContent = title;
            if (icon) {
                const image = new Image();
                image.alt = '';
                image.onload = () => {
                    URL.revokeObjectURL(image.src);
                    launch.querySelector('svg')?.replaceWith(image);
                };
                image.onerror = () => URL.revokeObjectURL(image.src);
                image.src = URL.createObjectURL(new Blob([icon], {type: 'image/png'}));
            }
        }
    } catch (error) {
        notice(t('Biblioteca no disponible.') + ' ' + explain(error), true);
    }
}

async function install(source: File | URL) {
    if (download) return;
    const token = download = new AbortController();
    const info = element('install-status');
    const bar = element<HTMLProgressElement>('install-progress');
    const amount = element('install-bytes');
    const percent = element('install-percent');
    const back = element('install-back');
    const name = source instanceof URL ? urlGameName(source) : source.name;
    const sizes = new Intl.NumberFormat(document.documentElement.lang, {style: 'unit', unit: 'megabyte', maximumFractionDigits: 1});
    element('install-options').hidden = true;
    element('install-transfer').hidden = false;
    element('install-name').textContent = name;
    back.textContent = t('Cancelar');
    back.focus();
    info.textContent = '';
    let nextUpdate = 0;
    function report(written: number, total: number) {
        // Fetch may deliver thousands of small chunks per second.
        if (written && written !== total) {
            const now = performance.now();
            if (now < nextUpdate) return;
            nextUpdate = now + 50;
        }
        const known = total > 0 && written <= total;
        if (known) {
            bar.max = total;
            bar.value = written;
        } else bar.removeAttribute('value');
        const done = known && total === written;
        const verb = source instanceof URL ? t('Descargando') : t('Copiando');
        amount.textContent = done ? t('Finalizando instalación…') : verb + ' · ' + sizes.format(written / 1e6) +
            (known ? ' / ' + sizes.format(total / 1e6) : '');
        percent.textContent = known ? Math.floor(100 * written / total) + ' %' : '';
    }
    report(0, 0);
    try {
        const data = source instanceof URL ? await fetch(source, {signal: token.signal}) : source;
        if (data instanceof Response && !data.ok) throw new Error('HTTP ' + data.status);
        await library.install(name, data, token.signal, report);
        if (!token.signal.aborted) installDialog.close();
        await refreshLibrary(token.signal.aborted ? undefined : name);
    } catch (error) {
        if (!token.signal.aborted) {
            token.abort();
            info.textContent = error instanceof DOMException && error.name === 'ConstraintError' ?
                t('Ya hay un juego instalado con ese nombre.') : explain(error);
        }
    } finally {
        element('install-options').hidden = false;
        element('install-transfer').hidden = true;
        back.textContent = 'Volver';
        download = undefined;
    }
}
element('show-url').onclick = () => showUrl(false);
element('install-game').onclick = () => {
    element('install-status').textContent = '';
    installDialog.showModal();
};
installDialog.onclose = () => download?.abort();
element('choose-install').onclick = () => installFile.click();
element('install-url').onclick = () => showUrl(true);
installFile.onchange = () => {
    const file = installFile.files?.[0];
    installFile.value = '';
    if (file) void install(file);
};
element<HTMLFormElement>('url-form').onsubmit = event => {
    event.preventDefault();
    try {
        const url = webUrl(urlInput.value.trim());
        urlDialog.close();
        if (installing) void install(url);
        else void load(url.href);
    } catch (error) { element('url-hint').textContent = explain(error); }
};
void refreshLibrary();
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
function bindRestartSetting(select: HTMLSelectElement, key: string, applied?: () => void) {
    let active = select.value;
    const change = async (next: string) => {
        if (next === active) return;
        if (select.disabled || loading || changingState) {
            select.value = active;
            return;
        }
        if (playing && currentLaunch && controller) {
            const source = currentLaunch;
            const sharedGame = currentSharedGame;
            const launch = launchSequence;
            changingState = true;
            updateStateControls();
            developerPanel.close();
            notice(t('Guardando…'));
            let resumeState: ArrayBuffer;
            try {
                resumeState = await controller.captureRestartState();
            } catch (error) {
                if (launch === launchSequence) {
                    select.value = active;
                    syncSettings();
                    notice(error instanceof Error ? error.message : String(error), true);
                    focusPlayer();
                }
                return;
            } finally {
                if (launch === launchSequence) {
                    changingState = false;
                    updateStateControls();
                }
            }
            if (launch !== launchSequence) return;
            if (!await load(source, undefined, sharedGame, resumeState)) {
                if (launchSequence !== launch + 1) return;
                const problem = description.textContent;
                select.value = active;
                syncSettings();
                if (await load(source, undefined, sharedGame, resumeState) && problem) notice(problem, true);
                return;
            }
        }
        active = next;
        localStorage.setItem(key, next);
        applied?.();
        syncSettings();
    };
    select.addEventListener('change', () => void change(select.value));
    return change;
}
const changeCpuBackend = bindRestartSetting(backend, 'jspspemu.cpuBackend');
bindRestartSetting(geWorker, geWorkerKey, () => {
    const url = new URL(location.href);
    const override = url.searchParams.get('ge');
    if (override === 'auto' || override === 'split' || override === 'unified') {
        url.searchParams.delete('ge');
        history.replaceState(null, '', url.href);
    }
});


function syncSettings() {
    const filter = localStorage.getItem('jspspemu.textureScaling');
    const artwork = artworkFilter();
    element('artwork-filter-value').textContent = artwork === 'original' ? t('Original') : artwork === 'xbrz' ? 'xBRZ' : 'Anime4K';
    element('filter-value').textContent = filter === 'off' ? t('Desactivado') : filter === 'bicubic' ? t('Bicúbico') :
        filter === 'anime4k' ? 'Anime4K' : 'xBRZ';
    const scale = renderScale();
    const automatic = automaticRendering();
    resolution.value = automatic ? 'auto' : String(scale);
    element('scale-value').textContent = automatic ? t('Automático') + ' · ' + scale + '×' : scale + '×';
    element('graphics-profile-value').textContent = presentation.profileLabel(scale);
    // Both renderers take their initial size from the canvas before it can be transferred.
    if (!controller && !initializing) {
        const canvas = element<HTMLCanvasElement>('webgpu_canvas');
        if (canvas.width !== 480 * scale) canvas.width = 480 * scale;
        if (canvas.height !== 272 * scale) canvas.height = 272 * scale;
    }
    element('backend-value').textContent = backend.selectedOptions[0].text;
    element('ge-worker-value').textContent = geWorker.selectedOptions[0].text;
    workerStatus.textContent = !workersAvailable ? 'Separate workers require cross-origin isolation and browser support for worker rendering.' :
        execution === 'renderer-worker' ? 'WebGPU rendering runs in a worker.' :
        execution === 'main' ? 'CPU and GE run on the main thread.' :
        geWorker.value === 'auto' ? 'CPU and GE run in workers.' : geWorker.selectedOptions[0].text;
}

function bindChoice(button: string, label: string, id: string, key?: string, fallback?: string) {
    element(button).onclick = async () => {
        const modal = dialog('choice');
        const choices = element('choice-buttons');
        element('choice-heading').textContent = t(label);
        choices.replaceChildren();
        const select = element<HTMLSelectElement>(id);
        const values = select ? Array.from(select.options) :
            id === 'artwork-filter' ? [new Option('Anime4K', 'anime4k'), new Option('xBRZ', 'xbrz'), new Option(t('Original'), 'original')] :
            [new Option('Off', 'off'), new Option('Bicubic', 'bicubic'), new Option('xBRZ', 'xbrz'), new Option('Anime4K', 'anime4k')];
        const selected = select?.value ?? localStorage.getItem(key!) ?? fallback;
        for (const option of values) {
            const item = document.createElement('button');
            item.className = 'button secondary';
            item.disabled = option.disabled;
            if (id === 'language' && option.value !== 'auto') item.lang = option.value;
            item.textContent = option.value === 'off' ? t('Desactivado') : option.value === 'bicubic' ? t('Bicúbico') : option.text;
            item.setAttribute('aria-pressed', String(option.value === selected));
            item.onclick = async () => {
                modal.close();
                if (select && select.value !== option.value) {
                    select.value = option.value;
                    select.dispatchEvent(new Event('change'));
                } else if (!select && key) localStorage.setItem(key, option.value);
                syncSettings();
            };
            choices.append(item);
        }
        modal.showModal();
        choices.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
    };
}
bindChoice('show-language', 'Idioma de la PSP', 'language');
const consoleNameDialog = dialog('console-name-dialog');
const consoleNameInput = element<HTMLInputElement>('console-name');
consoleNameInput.maxLength = consoleNameLimit;
element('console-name-value').textContent = consoleName;
element('show-console-name').onclick = () => {
    consoleNameInput.setCustomValidity('');
    consoleNameInput.value = consoleName;
    consoleNameDialog.showModal();
    consoleNameInput.select();
};
consoleNameInput.oninput = () => consoleNameInput.setCustomValidity('');
element<HTMLFormElement>('console-name-form').onsubmit = event => {
    if ((event.submitter as HTMLButtonElement | null)?.value === 'cancel') return;
    const name = normalizeConsoleName(consoleNameInput.value);
    if (!name) {
        event.preventDefault();
        consoleNameInput.setCustomValidity(t('Escribe un nombre válido.'));
        consoleNameInput.reportValidity();
        return;
    }
    localStorage.setItem(consoleNameKey, name);
    applyConsoleName(name);
};
function applyConsoleName(name: string) {
    consoleName = name;
    element('console-name-value').textContent = name;
    controller?.setNickname(name);
}
window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage || event.key !== consoleNameKey || !event.newValue) return;
    const name = normalizeConsoleName(event.newValue);
    if (name) applyConsoleName(name);
});
bindChoice('show-scale', 'Escala de renderizado', 'render-scale');
bindChoice('show-upscaler', 'Upscaler', 'presentation-upscaler');
bindChoice('show-filter', 'Filtro de texturas', 'texture-scaling', 'jspspemu.textureScaling', 'xbrz');
bindChoice('show-artwork-filter', 'Fondos e iconos de juegos', 'artwork-filter', artworkKey, 'anime4k');
bindChoice('show-backend', 'Motor de CPU', 'cpu-backend');
bindChoice('show-ge-worker', 'Worker gráfico', 'ge-worker');
const presentation = setupPresentation(screen, syncSettings);
function applyRenderQuality() {
    const quality = automaticRendering() ? automaticGraphics.quality : undefined;
    presentation.setAutomatic(quality && {fsr: quality.fsr, fxaa: quality.fxaa}, renderScale());
    syncSettings();
}
function applyRenderScale(scale: number | 'auto') {
    localStorage.setItem(renderScaleKey, String(scale));
    automaticGraphics.reset();
    applyRenderQuality();
}
resolution.onchange = () => applyRenderScale(resolution.value === 'auto' ? 'auto' : Number(resolution.value));
element('toggle-graphics-profile').onclick = () => {
    const scale = presentation.toggleProfile(renderScale());
    applyRenderScale(scale);
    notice(presentation.profileLabel(scale));
};
applyRenderQuality();

function consoleStatus() {
    return {
        build: {...build},
        game: playing ? game.textContent : null,
        loading, paused: playing && !launcher.hidden,
        fastForward: fastForward.getAttribute('aria-pressed') === 'true',
        cpuBackend: backend.value as CpuBackend,
        execution: controller instanceof WorkerEmulatorController ? controller.activeExecution ?? execution : execution,
        geWorker: geWorker.value,
        graphics: {scale: renderScale(), automatic: automaticRendering(), ...presentation.settings},
        presentedFrames: controller?.presentedFrames ?? 0, generatedFrames: controller?.generatedFrames ?? 0,
        display: controller?.displayActivity,
    };
}

function activeConsoleGame() {
    if (!playing || !controller) throw new Error('Start a game first.');
    return controller;
}

async function consoleStateOperation<T>(operation: (emulator: PlayerController) => Promise<T>) {
    const emulator = activeConsoleGame();
    if (changingState || loading) throw new Error('A state operation is already in progress.');
    const sequence = launchSequence;
    changingState = true;
    updateStateControls();
    try { return await operation(emulator); }
    finally {
        if (sequence === launchSequence) {
            changingState = false;
            updateStateControls();
        }
    }
}

async function consoleOpen(source: () => File | string | Promise<File>, profileShaders = false) {
    if (loading || changingState) throw new Error('Wait for the current player operation to finish.');
    if (!await load(await source(), undefined, undefined, undefined, profileShaders)) {
        throw new Error(description.textContent || 'Could not open the game.');
    }
    return consoleStatus();
}

let pressingDebugButtons = false;
const developerConsole = Object.freeze({
    status: consoleStatus,
    games() { return library.names(); },
    open(name: string, options?: {profileShaders?: boolean}) {
        return consoleOpen(() => library.open(name), options?.profileShaders);
    },
    openUrl(url: string, options?: {profileShaders?: boolean}) {
        return consoleOpen(() => webUrl(url).href, options?.profileShaders);
    },
    async reload() {
        if (loading || changingState) throw new Error('Wait for the current player operation to finish.');
        await fetchLatestPlayer();
        if (loading || changingState) throw new Error('Wait for the current player operation to finish.');
        location.reload();
    },
    measure(durationMs?: number) {
        return samplePerformance(() => {
            if (!playing || !controller || !launcher.hidden || document.hidden) return;
            return {session: launchSequence, presented: controller.presentedFrames, generated: controller.generatedFrames,
                vblanks: controller.displayActivity?.vblanks ?? 0, flips: controller.displayActivity?.flips ?? 0};
        }, durationMs);
    },
    pause() { activeConsoleGame(); showHome(true); },
    resume() { activeConsoleGame(); showHome(false); },
    fastForward(enabled: boolean) {
        activeConsoleGame();
        if (typeof enabled !== 'boolean') throw new TypeError('Fast-forward must be a boolean.');
        setFastForward(enabled);
    },
    async press(button: keyof typeof touchButtons | (keyof typeof touchButtons)[], durationMs = 120) {
        const emulator = activeConsoleGame();
        const buttons = Array.isArray(button) ? button : [button];
        if (!buttons.length || buttons.some(name => !Object.prototype.hasOwnProperty.call(touchButtons, name))) {
            throw new RangeError('Choose one or more PSP buttons.');
        }
        if (!Number.isFinite(durationMs) || durationMs < 30 || durationMs > 30000) throw new RangeError('Invalid button hold time.');
        if (pressingDebugButtons || !launcher.hidden || pspDialog.open) throw new Error('The game cannot accept debug input right now.');
        pressingDebugButtons = true;
        try {
            emulator.setDebugButtons(buttons.reduce((mask, name) => mask | touchButtons[name], PspCtrlButtons.none));
            await new Promise(resolve => setTimeout(resolve, durationMs));
        } finally {
            emulator.setDebugButtons(PspCtrlButtons.none);
            pressingDebugButtons = false;
        }
    },
    graphics(options: {scale?: number | 'auto'; upscaler?: Upscaler; fxaa?: boolean; interpolation?: boolean} = {}) {
        const {scale, upscaler, fxaa, interpolation} = options;
        if (scale !== undefined && scale !== 'auto' && ![1, 2, 3, 4].includes(scale)) throw new RangeError('Invalid render scale.');
        if (upscaler !== undefined && !['off', 'fsr', 'anime4k', 'xbrz'].includes(upscaler)) throw new RangeError('Invalid upscaler.');
        if (fxaa !== undefined && typeof fxaa !== 'boolean') throw new TypeError('FXAA must be a boolean.');
        if (interpolation !== undefined && typeof interpolation !== 'boolean') throw new TypeError('Interpolation must be a boolean.');
        if ((scale === 'auto' || (scale === undefined && automaticRendering())) && (upscaler !== undefined || fxaa !== undefined)) {
            throw new Error('Choose a fixed scale to set the upscaler or FXAA manually.');
        }
        if (scale !== undefined) applyRenderScale(scale);
        if (upscaler !== undefined) presentation.chooseUpscaler(upscaler);
        if (fxaa !== undefined) presentation.setEffect('fxaa', fxaa);
        if (interpolation !== undefined) presentation.setEffect('interpolation', interpolation);
        return consoleStatus().graphics;
    },
    async cpu(backendValue: CpuBackend) {
        if (!Array.from(backend.options).some(option => option.value === backendValue && !option.disabled)) {
            throw new RangeError('This CPU backend is not available.');
        }
        if (loading || changingState) throw new Error('Wait for the current player operation to finish.');
        backend.value = backendValue;
        await changeCpuBackend(backendValue);
        const status = consoleStatus();
        if (status.cpuBackend !== backendValue) throw new Error('The CPU backend could not be changed.');
        return status;
    },
    logs(level: ConsoleLogLevel) {
        setConsoleLogLevel(level);
        debugLogLevel = level;
        if (controller instanceof WorkerEmulatorController) controller.setDebugLogLevel(level);
    },
    async gpu() { return activeConsoleGame().getGpuStats(); },
    async startShaderProfile() { await activeConsoleGame().startShaderProfile(); },
    async stopShaderProfile() { return activeConsoleGame().stopShaderProfile(); },
    async breakpoints(addresses?: number[]) { return activeConsoleGame().debugBreakpoints(addresses); },
    async step() {
        await activeConsoleGame().stepGuestInstruction();
        showHome(false);
    },
    snapshot() { return consoleStateOperation(emulator => emulator.captureSnapshot()); },
    async restore(snapshot: ArrayBuffer | Blob) {
        const data = snapshot instanceof Blob ? await snapshot.arrayBuffer() : snapshot;
        if (!(data instanceof ArrayBuffer) || !data.byteLength) throw new TypeError('Expected a nonempty snapshot buffer or file.');
        await consoleStateOperation(emulator => emulator.restoreSnapshot(data));
    },
    async screenshot() {
        if (!activeConsoleGame().presentedFrames) throw new Error('Wait for the first game frame.');
        const webgpu = element<HTMLCanvasElement>('webgpu_canvas');
        return captureConsoleScreenshot(webgpu.style.display === 'none' ? element<HTMLCanvasElement>('canvas') : webgpu);
    },
});
Object.defineProperty(window, 'jspspemu', {value: developerConsole});
installDeveloperBridge(developerConsole, typeof PLAYER_EMBED_ORIGINS === 'undefined' ? [] : PLAYER_EMBED_ORIGINS);

player.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files') || loading) return;
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
});
player.addEventListener('dragleave', event => {
    if (!player.contains(event.relatedTarget as Node | null)) setDragging(false);
});
document.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
    setDragging(false);
    const file = event.dataTransfer?.files[0];
    if (file && !pspDialog.open && !document.querySelector('dialog:modal')) {
        event.preventDefault();
        void load(file);
    }
});

touchToggle.addEventListener('click', () => {
    touchEnabled = !touchEnabled;
    usingPhysicalControls = false;
    localStorage.setItem('jspspemu.touch', touchEnabled ? 'on' : 'off');
    updateTouchControls();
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
    const label = active ? t('Salir de pantalla completa') : t('Pantalla completa');
    fullscreen.setAttribute('aria-label', label);
    fullscreen.setAttribute('aria-pressed', String(active));
    fullscreen.title = label;
    element('fullscreen-label').textContent = label;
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
    focusPlayer();
}
fullscreen.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreen);
document.addEventListener('webkitfullscreenchange', updateFullscreen);
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && expanded) {
        setExpanded(false);
        fullscreen.focus({ preventScroll: true });
    }
});
updateFullscreen();

element('show-controls').addEventListener('click', () => controlsDialog.showModal());
developerToggle.addEventListener('click', async () => {
    if (developerPanel.open) {
        developerPanel.close();
        return;
    }
    developerPanel.showModal();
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
    syncSettings();
});

share.addEventListener('click', () => {
    shareLink.value = location.href;
    shareStatus.textContent = '';
    openPlayerDialog(shareDialog);
    shareLink.select();
});
element('copy-link').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(shareLink.value);
        shareStatus.textContent = t('Enlace copiado.');
    } catch {
        shareLink.select();
        shareStatus.textContent = t('Copia el enlace seleccionado.');
    }
});


showHome(true);
const dropbox = setupDropbox(confirmAction, () => playing || loading, () => menu.select(2), notice, async () => {
    if (!playing || loading || !controller) return;
    await controller.refreshStateSlots();
    updateStateControls();
});
setupMemoryStick(dropbox.mount);
const fragment = location.hash.slice(1);
if (fragment && !new URLSearchParams(fragment).has('access_token')) void load(fragment);
