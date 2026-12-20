import * as store from './store.js';

export type ThemePref = 'dark' | 'light' | 'system';

const media = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

export function themePref(): ThemePref {
  const p = store.load<ThemePref>('theme', 'dark');
  return p === 'light' ? 'light' : 'dark';
}

export function effectiveTheme(): 'dark' | 'light' {
  const p = themePref();
  return p === 'system' ? (media.matches ? 'dark' : 'light') : p;
}

export function applyTheme(): void {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  void window.lmx.setTheme({ bar: color('--sidebar'), symbols: color('--text-2'), back: color('--bg') });
  listeners.forEach((l) => l());
}

export function setThemePref(p: ThemePref): void {
  store.save('theme', p);
  applyTheme();
}

export function onTheme(cb: () => void): void {
  listeners.add(cb);
}

media.addEventListener('change', () => {
  if (themePref() === 'system') applyTheme();
});
