// The menu uses the same standard gamepad mapping as the PSP input contributor.
type Command = 'up' | 'down' | 'left' | 'right' | 'enter' | 'back' | 'home' | 'remove';

export function padCommand(pad: Gamepad): Command | undefined {
    const pressed = (i: number) => pad.buttons[i]?.pressed;
    if (pressed(10)) return 'home';
    if (pressed(1)) return 'back';
    if (pressed(3)) return 'remove';
    if (pressed(0) || pressed(9)) return 'enter';
    if (pressed(12) || pad.axes[1] < -.55) return 'up';
    if (pressed(13) || pad.axes[1] > .55) return 'down';
    if (pressed(14) || pressed(4) || pad.axes[0] < -.55) return 'left';
    if (pressed(15) || pressed(5) || pad.axes[0] > .55) return 'right';
}

const keys = new Map<string, Command>([
    ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
    ['Enter', 'enter'], ['s', 'enter'], ['d', 'back'], ['Escape', 'back'], ['Delete', 'remove'],
]);

export function setupMenu(home: () => void, back: () => void) {
    const launcher = document.getElementById('launcher')!;
    const bar = launcher.querySelector<HTMLElement>('.tabs')!;
    const tabs = Array.from(bar.querySelectorAll('button'));
    const motion = matchMedia('(prefers-reduced-motion: no-preference)');
    const sections = tabs.map(button => document.getElementById(button.getAttribute('aria-controls')!)!);
    const selection = new Map<HTMLElement, HTMLElement>();
    let current = 0;
    const items = (scope: HTMLElement) => Array.from(scope.querySelectorAll<HTMLElement>(
        'button:enabled:not(.remove-game), a[href], select:enabled, input:enabled')).filter(el => el.getClientRects().length);

    function highlight(item: HTMLElement, focus: boolean) {
        const scope = sections[current];
        const previous = selection.get(scope);
        if (previous === item && !focus) return;
        // Selection changes row heights. Animate the visual displacement while
        // keeping hit testing, scrolling and keyboard focus on the new layout.
        const moving = focus && previous && previous !== item && motion.matches && item.matches('.entry');
        const rows = moving ? Array.from(scope.querySelectorAll<HTMLElement>('.entry')) : [];
        const before = rows.map(row => row.getBoundingClientRect().top);
        previous?.removeAttribute('data-selected');
        selection.set(scope, item);
        item.setAttribute('data-selected', '');
        if (focus) {
            item.focus({preventScroll: true});
            item.scrollIntoView({block: 'nearest', inline: 'nearest'});
        }
        for (const row of rows) {
            for (const animation of row.getAnimations()) if (animation.id === 'move-row') animation.cancel();
        }
        const after = rows.map(row => row.getBoundingClientRect().top);
        rows.forEach((row, i) => {
            const shift = Math.max(-48, Math.min(48, before[i] - after[i]));
            if (!shift && row !== item) return;
            row.animate([{transform: `translateY(${shift}px) scale(${row === item ? .91 : 1})`}, {transform: 'none'}],
                {id: 'move-row', duration: 235, easing: 'cubic-bezier(.16,.76,.26,1)'});
        });
    }

    function select(index: number, focus = true) {
        launcher.style.setProperty('--slide', index < current ? '-38px' : '38px');
        current = (index + tabs.length) % tabs.length;
        bar.style.setProperty('--tab', String(current));
        tabs.forEach((tab, i) => {
            tab.setAttribute('aria-pressed', String(current === i));
            sections[i].hidden = current !== i;
        });
        const section = sections[current];
        const rows = items(section);
        const item = selection.get(section);
        const selected = item && rows.includes(item) ? item : rows.find(row => !(row instanceof HTMLInputElement));
        if (selected) highlight(selected, focus);
    }
    tabs.forEach((tab, i) => {
        tab.onclick = () => select(i);
        sections[i].addEventListener('focusin', e => {
            if (e.target instanceof HTMLElement && !e.target.matches('input, .remove-game')) highlight(e.target, false);
        });
    });
    select(0, false);

    function command(key: Command, gamepad = false) {
        const modal = document.activeElement?.closest<HTMLDialogElement>('dialog:modal') ?? document.querySelector<HTMLDialogElement>('dialog:modal');
        if (modal?.id === 'psp-system-dialog') return false;
        const focus = document.activeElement;
        if (key === 'remove') {
            if (modal || launcher.hidden) return false;
            selection.get(sections[current])?.closest('li')?.querySelector<HTMLButtonElement>('.remove-game')?.click();
            return true;
        }
        if (modal) {
            if (key === 'back' || key === 'home') { modal.requestClose ? modal.requestClose() : modal.close(); return true; }
            if (focus instanceof HTMLSelectElement && (key === 'left' || key === 'right')) {
                const index = focus.selectedIndex + (key === 'left' ? -1 : 1);
                if (focus.options[index] && !focus.options[index].disabled) {
                    focus.selectedIndex = index;
                    focus.dispatchEvent(new Event('change'));
                }
                return true;
            }
            if (key === 'enter') {
                if (focus instanceof HTMLInputElement && focus.form) focus.form.requestSubmit();
                else if (focus instanceof HTMLElement) focus.click();
                return true;
            }
            const list = items(modal);
            const i = list.indexOf(focus as HTMLElement);
            const step = key === 'up' || key === 'left' ? -1 : 1;
            list[(i + step + list.length) % list.length]?.focus();
            return true;
        }
        if (launcher.hidden) {
            if (key !== 'home' && (gamepad || key !== 'back')) return false;
            home();
            return true;
        }
        const scope = sections[current];
        if (key === 'back' || key === 'home') {
            if (current && key !== 'home') select(0);
            else back();
        } else if (key === 'left' || key === 'right') {
            select(current + (key === 'left' ? -1 : 1));
        } else if (key === 'enter') {
            (selection.get(scope) ?? items(scope)[0])?.click();
        } else {
            const list = items(scope);
            const i = list.indexOf((focus instanceof HTMLInputElement ? focus : selection.get(scope))!);
            const step = key === 'up' ? -1 : 1;
            const next = list[(i + step + list.length) % list.length];
            if (next instanceof HTMLInputElement) next.focus();
            else if (next) highlight(next, true);
        }
        return true;
    }

    document.getElementById('select-action')!.onclick = () => command('enter');
    document.getElementById('back-action')!.onclick = () => command('back');
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        const key = keys.get(e.key);
        if (!key || (launcher.hidden && !document.querySelector('dialog:modal') && e.key !== 'Escape')) return;
        const target = e.target as HTMLElement;
        if (target.closest('#psp-system-dialog')) return;
        if (target.closest('input,textarea,select') && e.key !== 'Escape') return;
        if (e.key === 'Enter' && target.closest('a,button')) return;
        if (e.repeat && (key === 'enter' || key === 'back')) { e.preventDefault(); return; }
        if (command(key)) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, true);

    let held: Command | undefined;
    let repeat = 0;
    function poll(time: number) {
        const pad = navigator.getGamepads?.().find(p => p?.connected);
        const key = pad ? padCommand(pad) : undefined;
        if (key && (key !== held || time >= repeat)) {
            if (document.hasFocus()) command(key, true);
            repeat = ['home', 'enter', 'back', 'remove'].includes(key) ? Infinity : time + (key === held ? 105 : 370);
        }
        held = key;
        requestAnimationFrame(poll);
    }
    requestAnimationFrame(poll);
    return { select, highlight };
}
