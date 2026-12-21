import type {PresentationSettings} from '../core/gpu/webgpu/presentation';
import {t} from './locale';

export function setupPresentation(screen: HTMLElement) {
    let renderer: {setPresentation(settings: PresentationSettings): void} | undefined;
    const settings: PresentationSettings = {fsr: false, fxaa: false, interpolation: false, height: 0};
    function measure() {
        const height = Math.round(screen.getBoundingClientRect().height * window.devicePixelRatio);
        if (!height || settings.height === height) return;
        settings.height = height;
        if (settings.fsr) renderer?.setPresentation({...settings});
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
        window.addEventListener('launcher-language', sync);
        button.onclick = () => {
            settings[key] = !settings[key];
            localStorage.setItem(preference, settings[key] ? 'on' : 'off');
            sync();
            renderer?.setPresentation({...settings});
        };
    }

    return (driver: typeof renderer) => {
        measure();
        renderer = driver;
        if (settings.fsr || settings.fxaa || settings.interpolation) renderer?.setPresentation({...settings});
    };
}
