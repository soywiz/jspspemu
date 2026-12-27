import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import {t} from './locale';

const graphicsProfiles = [
    {scale: 4, anime4k: false}, {scale: 2, anime4k: true},
    {scale: 1, anime4k: true}, {scale: 4, anime4k: true},
];
type Upscaler = 'off' | 'fsr' | 'anime4k';

export function setupPresentation(screen: HTMLElement, changed: () => void) {
    let renderer: {setPresentation(settings: PresentationSettings, size?: PresentationRenderSize): void} | undefined;
    const animeKey = 'jspspemu.anime4k';
    const fsrKey = 'jspspemu.fsr';
    const anime4k = localStorage.getItem(animeKey) === 'on';
    const settings: PresentationSettings = {fsr: !anime4k && localStorage.getItem(fsrKey) === 'on',
        fxaa: false, interpolation: false, height: 0, anime4k};
    const upscaler = document.querySelector<HTMLSelectElement>('#presentation-upscaler')!;
    const upscalerValue = document.getElementById('upscaler-value')!;
    const upscalerHint = document.getElementById('upscaler-hint')!;

    function syncUpscaler() {
        upscaler.value = settings.anime4k ? 'anime4k' : settings.fsr ? 'fsr' : 'off';
        upscalerValue.textContent = settings.anime4k ? 'Anime4K' : settings.fsr ? 'FSR 1' : t('Desactivado');
        upscalerHint.hidden = !settings.fsr;
    }

    function setUpscaler(mode: Upscaler) {
        settings.anime4k = mode === 'anime4k';
        settings.fsr = mode === 'fsr';
        localStorage.setItem(animeKey, settings.anime4k ? 'on' : 'off');
        localStorage.setItem(fsrKey, settings.fsr ? 'on' : 'off');
        syncUpscaler();
    }

    function chooseUpscaler(mode: Upscaler) {
        setUpscaler(mode);
        renderer?.setPresentation({...settings});
        changed();
    }

    syncUpscaler();
    window.addEventListener('launcher-language', syncUpscaler);
    upscaler.onchange = () => chooseUpscaler(upscaler.value as Upscaler);

    const resize = (scale: number) => renderer?.setPresentation({...settings}, {width: 480 * scale, height: 272 * scale});
    const syncButtons: (() => void)[] = [];
    function measure() {
        const height = Math.round(screen.getBoundingClientRect().height * window.devicePixelRatio);
        if (!height || settings.height === height) return;
        settings.height = height;
        if (settings.fsr && !settings.anime4k) renderer?.setPresentation({...settings});
    }
    new ResizeObserver(measure).observe(screen);
    window.addEventListener('resize', measure);

    for (const key of ['fxaa', 'interpolation'] as const) {
        const button = document.getElementById('toggle-' + key);
        const state = document.getElementById(key + '-state');
        if (!button || !state) continue;
        const preference = 'jspspemu.' + key;
        settings[key] = localStorage.getItem(preference) === 'on';
        const sync = () => {
            button.setAttribute('aria-pressed', String(settings[key]));
            state.textContent = t(settings[key] ? 'Activado' : 'Desactivado');
        };
        sync();
        syncButtons.push(sync);
        window.addEventListener('launcher-language', sync);
        button.onclick = () => {
            settings[key] = !settings[key];
            localStorage.setItem(preference, settings[key] ? 'on' : 'off');
            sync();
            renderer?.setPresentation({...settings});
            changed();
        };
    }

    return {
        attach(driver: NonNullable<typeof renderer>, scale: number) {
            measure();
            renderer = driver;
            resize(scale);
        },
        resize,
        toggleFsr() {
            chooseUpscaler(settings.fsr ? 'off' : 'fsr');
            return settings.fsr;
        },
        profileLabel(scale: number) {
            if (settings.anime4k) return scale + '× + Anime4K' + (settings.fxaa ? ' + FXAA' : '');
            return scale === 4 && settings.fxaa && settings.fsr ? '4× + FXAA + FSR' : t('Personalizado');
        },
        toggleProfile(scale: number) {
            const current = graphicsProfiles.findIndex(profile => profile.scale === scale && profile.anime4k === settings.anime4k);
            const {scale: nextScale, anime4k} = graphicsProfiles[(current + 1) % graphicsProfiles.length];
            setUpscaler(anime4k ? 'anime4k' : 'fsr');
            settings.fxaa = !anime4k;
            localStorage.setItem('jspspemu.fxaa', settings.fxaa ? 'on' : 'off');
            for (const sync of syncButtons) sync();
            return nextScale;
        },
    };
}
