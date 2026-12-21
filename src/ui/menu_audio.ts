import {t} from './locale';

// The launcher has its own quiet output. It never changes the game's audio graph.
let context: AudioContext | undefined;
const preference = 'jspspemu.menuSounds';
let enabled = localStorage.getItem(preference) !== 'off';

export function menuAudio() {
    if (!enabled || document.hidden || !globalThis.AudioContext) return;
    if (!context && navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try {
        context ??= new AudioContext();
        if (context.state === 'suspended') void context.resume().catch(() => {});
        return context;
    } catch { return; }
}

export function cue(confirm = false) {
    const ctx = menuAudio();
    if (!ctx) return;
    const note = (hz: number, offset: number, duration: number) => {
        const start = ctx.currentTime + offset;
        const tone = ctx.createOscillator();
        const level = ctx.createGain();
        tone.frequency.value = hz;
        level.gain.setValueAtTime(0, start);
        level.gain.linearRampToValueAtTime(.035, start + .004);
        level.gain.exponentialRampToValueAtTime(.0001, start + duration);
        tone.connect(level).connect(ctx.destination);
        tone.start(start);
        tone.stop(start + duration);
    };
    if (confirm) {
        note(660, 0, .105);
        note(990, .048, .14);
    } else note(784, 0, .075);
}

export function setupMenuAudio(launcher: HTMLElement) {
    const toggle = document.getElementById('toggle-sounds');
    if (!toggle) return;
    const sync = () => {
        toggle.setAttribute('aria-pressed', String(enabled));
        document.getElementById('sound-state')!.textContent = enabled ? t('Activados') : t('Desactivados');
    };
    sync();
    window.addEventListener('launcher-language', sync);
    toggle.onclick = () => {
        enabled = !enabled;
        localStorage.setItem(preference, enabled ? 'on' : 'off');
        sync();
        if (enabled) cue(true);
    };
    // Capture before launching a game hides the menu. Both pad and keyboard
    // activation use the same buttons as mouse and touch.
    document.addEventListener('click', event => {
        if (launcher.hidden || !(event.target instanceof Element)) return;
        const target = event.target.closest('button, a');
        if (!target || target.closest('.tabs, .legend, #toggle-sounds, #psp-system-dialog')) return;
        if (target.closest('#launcher, .system-bar, dialog')) cue(true);
    }, true);
}
