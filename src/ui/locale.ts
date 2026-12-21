import {Config, pspLanguageTags} from '../hle/config';
import type {PspLanguages} from '../hle/structs';
import {translate} from './translations';

const languageKey = 'jspspemu.language';
const names = ['日本語', 'English', 'Français', 'Español', 'Deutsch', 'Italiano', 'Nederlands',
    'Português', 'Русский', '한국어', '繁體中文', '简体中文'] as const;
let current = Config.detectLanguage();
export const t = (text: string) => translate(text, current);
export const pspLanguage = () => current;

// Bind only the initial markup, before demo titles or user filenames enter the DOM.
function staticLabels(root: HTMLElement) {
    const update: (() => void)[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const original = node.data;
        const key = original.trim();
        if (key) update.push(() => node.data = original.replace(key, () => t(key)));
    }
    for (const element of root.querySelectorAll('[title], [aria-label], [placeholder]')) {
        for (const attribute of ['title', 'aria-label', 'placeholder']) {
            const key = element.getAttribute(attribute);
            if (key) update.push(() => element.setAttribute(attribute, t(key)));
        }
    }
    return () => update.forEach(apply => apply());
}

export function setupLanguage(root: HTMLElement, changed: (language: PspLanguages) => void) {
    const applyLabels = staticLabels(root);
    const select = document.querySelector<HTMLSelectElement>('#language')!;
    const label = document.getElementById('language-value')!;
    select.add(new Option('', 'auto'));
    pspLanguageTags.forEach((tag, id) => select.add(new Option(names[id], tag)));
    const saved = localStorage.getItem(languageKey);
    select.value = pspLanguageTags.find(tag => tag === saved) ?? 'auto';

    function sync() {
        const browser = Config.detectLanguage();
        current = select.value === 'auto' ? browser : Config.detectLanguage([select.value]);
        document.documentElement.lang = pspLanguageTags[current];
        applyLabels();
        select.options[0].text = t('Idioma del navegador') + ' · ' + names[browser];
        label.textContent = select.selectedOptions[0].text;
        document.getElementById('demo-search')!.setAttribute('placeholder', t('Buscar demos') + '…');
        document.getElementById('home-button')!.title = t('Menú') + ' (Esc)';
    }

    sync();
    select.onchange = () => {
        if (select.value === 'auto') localStorage.removeItem(languageKey);
        else localStorage.setItem(languageKey, select.value);
        sync();
        changed(current);
    };
    window.addEventListener('languagechange', () => {
        sync();
        changed(current);
    });
}
