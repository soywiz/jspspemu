import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import {t} from './locale';

const graphicsProfiles = [
    {scale: 4, anime4k: false}, {scale: 2, anime4k: true},
    {scale: 1, anime4k: true}, {scale: 4, anime4k: true},
];

export function setupPresentation(screen: HTMLElement, changed: () => void) {
    let renderer: {setPresentation(settings: PresentationSettings, size?: PresentationRenderSize): void} | undefined;
    const animeKey = 'jspspemu.anime4k';
    const settings: PresentationSettings = {fsr: false, fxaa: false, interpolation: false, height: 0,
        anime4k: localStorage.getItem(animeKey) === 'on'};
    const syncButtons: (() => void)[] = [];
    function measure() {
        const height = Math.round(screen.getBoundingClientRect().height * window.devicePixelRatio);
        if (!height || settings.height === height) return;
        settings.height = height;
        if (settings.fsr && !settings.anime4k) renderer?.setPresentation({...settings});
    }
    new ResizeObserver(measure).observe(screen);
    window.addEventListener('resize', measure);

    for (const key of ['fsr', 'fxaa', 'interpolation'] as const) {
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
            if (key === 'fsr' && settings.fsr) {
                settings.anime4k = false;
                localStorage.setItem(animeKey, 'off');
            }
            sync();
            renderer?.setPresentation({...settings});
            changed();
        };
    }

    return {
        attach(driver: NonNullable<typeof renderer>, scale: number) {
            measure();
            renderer = driver;
            renderer.setPresentation({...settings}, {width: 480 * scale, height: 272 * scale});
        },
        profileLabel(scale: number) {
            if (settings.anime4k) return scale + '× + Anime4K' + (settings.fxaa ? ' + FXAA' : '');
            return scale === 4 && settings.fxaa && settings.fsr ? '4× + FXAA + FSR' : t('Personalizado');
        },
        toggleProfile(scale: number) {
            const current = graphicsProfiles.findIndex(profile => profile.scale === scale && profile.anime4k === settings.anime4k);
            const {scale: nextScale, anime4k} = graphicsProfiles[(current + 1) % graphicsProfiles.length];
            settings.anime4k = anime4k;
            settings.fsr = settings.fxaa = !anime4k;
            localStorage.setItem(animeKey, anime4k ? 'on' : 'off');
            for (const key of ['fsr', 'fxaa'] as const) localStorage.setItem('jspspemu.' + key, settings[key] ? 'on' : 'off');
            for (const sync of syncButtons) sync();
            renderer?.setPresentation({...settings}, {width: 480 * nextScale, height: 272 * nextScale});
            return nextScale;
        },
    };
}
