import {presentationSize, type PresentationRenderSize, type PresentationSettings} from '../core/gpu/webgpu/presentation';
import {t} from './locale';

const graphicsProfiles = [
    {scale: 1, upscaler: 'anime4k', fxaa: false},
    {scale: 1, upscaler: 'xbrz', fxaa: false},
    {scale: 4, upscaler: 'fsr', fxaa: true},
] as const;
export type Upscaler = 'off' | 'fsr' | 'anime4k' | 'xbrz';
const names = {fsr: 'FSR 1', anime4k: 'Anime4K', xbrz: 'xBRZ'};

export function setupPresentation(screen: HTMLElement, changed: () => void) {
    let renderer: {setPresentation(settings: PresentationSettings, size?: PresentationRenderSize): void} | undefined;
    const animeKey = 'jspspemu.anime4k';
    const xbrzKey = 'jspspemu.presentationXbrz';
    const fsrKey = 'jspspemu.fsr';
    const anime4k = localStorage.getItem(animeKey) === 'on';
    const xbrz = !anime4k && localStorage.getItem(xbrzKey) === 'on';
    const settings: PresentationSettings = {fsr: !anime4k && !xbrz && localStorage.getItem(fsrKey) !== 'off',
        fxaa: false, interpolation: false, height: 0, anime4k, xbrz};
    const upscaler = document.querySelector<HTMLSelectElement>('#presentation-upscaler')!;
    const upscalerValue = document.getElementById('upscaler-value')!;
    const upscalerHint = document.getElementById('upscaler-hint')!;
    const upscalerButton = document.querySelector<HTMLButtonElement>('#show-upscaler')!;
    let automatic: Pick<PresentationSettings, 'fsr' | 'fxaa'> | undefined;

    const manualUpscaler = (): Upscaler => settings.anime4k ? 'anime4k' : settings.xbrz ? 'xbrz' : settings.fsr ? 'fsr' : 'off';
    const currentUpscaler = (): Upscaler => automatic ? (automatic.fsr ? 'fsr' : 'off') : manualUpscaler();
    const activeSettings = (): PresentationSettings => automatic ?
        {...settings, ...automatic, anime4k: false, xbrz: false} : {...settings};

    function syncUpscaler() {
        const mode = currentUpscaler();
        upscaler.value = mode;
        upscalerValue.textContent = mode === 'off' ? t('Desactivado') : names[mode];
        upscalerHint.hidden = mode !== 'fsr';
        upscaler.disabled = upscalerButton.disabled = automatic !== undefined;
    }

    function setUpscaler(mode: Upscaler) {
        settings.anime4k = mode === 'anime4k';
        settings.xbrz = mode === 'xbrz';
        settings.fsr = mode === 'fsr';
        localStorage.setItem(animeKey, settings.anime4k ? 'on' : 'off');
        localStorage.setItem(xbrzKey, settings.xbrz ? 'on' : 'off');
        localStorage.setItem(fsrKey, settings.fsr ? 'on' : 'off');
        syncUpscaler();
    }

    function chooseUpscaler(mode: Upscaler) {
        if (automatic) return;
        setUpscaler(mode);
        renderer?.setPresentation(activeSettings());
        changed();
    }

    syncUpscaler();
    window.addEventListener('launcher-language', syncUpscaler);
    upscaler.onchange = () => chooseUpscaler(upscaler.value as Upscaler);

    const renderSize = (scale: number): PresentationRenderSize => ({width: 480 * scale, height: 272 * scale});
    const resize = (scale: number) => renderer?.setPresentation(activeSettings(), renderSize(scale));
    const syncButtons: (() => void)[] = [];
    function setEffect(key: 'fxaa' | 'interpolation', enabled: boolean) {
        if (key === 'fxaa' && automatic) return;
        settings[key] = enabled;
        localStorage.setItem('jspspemu.' + key, enabled ? 'on' : 'off');
        for (const sync of syncButtons) sync();
        renderer?.setPresentation(activeSettings());
        changed();
    }
    function measure() {
        const height = Math.round(screen.getBoundingClientRect().height * window.devicePixelRatio);
        if (!height || settings.height === height) return;
        settings.height = height;
        if (currentUpscaler() === 'fsr') renderer?.setPresentation(activeSettings());
    }
    new ResizeObserver(measure).observe(screen);
    window.addEventListener('resize', measure);

    for (const key of ['fxaa', 'interpolation'] as const) {
        const button = document.querySelector<HTMLButtonElement>('#toggle-' + key);
        const state = document.getElementById(key + '-state');
        if (!button || !state) continue;
        const preference = 'jspspemu.' + key;
        settings[key] = localStorage.getItem(preference) === 'on';
        const sync = () => {
            const override = key === 'fxaa' ? automatic : undefined;
            const enabled = override?.fxaa ?? settings[key];
            button.disabled = override !== undefined;
            button.setAttribute('aria-pressed', String(enabled));
            state.textContent = t(enabled ? 'Activado' : 'Desactivado');
        };
        sync();
        syncButtons.push(sync);
        window.addEventListener('launcher-language', sync);
        button.onclick = () => {
            if (button.disabled) return;
            setEffect(key, !settings[key]);
        };
    }

    return {
        get settings() { return {...activeSettings(), upscaler: currentUpscaler()}; },
        chooseUpscaler,
        setEffect,
        attach(driver: NonNullable<typeof renderer>, scale: number) {
            measure();
            renderer = driver;
            resize(scale);
        },
        isFsrActive(scale: number) {
            const {width, height} = renderSize(scale);
            return presentationSize(width, height, activeSettings()).fsr;
        },
        setAutomatic(overrides: Pick<PresentationSettings, 'fsr' | 'fxaa'> | undefined, scale: number) {
            automatic = overrides;
            syncUpscaler();
            for (const sync of syncButtons) sync();
            resize(scale);
        },
        toggleFsr() {
            chooseUpscaler(settings.fsr ? 'off' : 'fsr');
            return settings.fsr;
        },
        profileLabel(scale: number) {
            const mode = currentUpscaler();
            return scale + '×' + (activeSettings().fxaa ? ' + FXAA' : '') + (mode === 'off' ? '' : ' + ' + names[mode]);
        },
        toggleProfile(scale: number) {
            const mode = manualUpscaler();
            const current = graphicsProfiles.findIndex(profile => profile.scale === scale && profile.upscaler === mode && profile.fxaa === settings.fxaa);
            const {scale: nextScale, upscaler, fxaa} = graphicsProfiles[(current + 1) % graphicsProfiles.length];
            setUpscaler(upscaler);
            settings.fxaa = fxaa;
            localStorage.setItem('jspspemu.fxaa', settings.fxaa ? 'on' : 'off');
            for (const sync of syncButtons) sync();
            return nextScale;
        },
    };
}
