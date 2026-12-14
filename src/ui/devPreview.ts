import { MockHootAdapter, type AccentColorId, type HootController, type ThemeMode } from '../contracts';

export function isMockPreview(search: string = window.location.search): boolean {
  return new URLSearchParams(search).has('mock');
}

export function createPreviewController(): HootController {
  return new MockHootAdapter();
}

function resolveEffectiveTheme(mode: ThemeMode | null): ThemeMode {
  if (mode) return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function applyTheme(mode: ThemeMode | null, root: HTMLElement = document.documentElement): void {
  if (mode) {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
  if (typeof document !== 'undefined') {
    const meta = document.getElementById('hoot-theme-color');
    if (meta) {
      const effective = resolveEffectiveTheme(mode);
      meta.setAttribute('content', effective === 'dark' ? '#111110' : '#F7F6F2');
    }
  }
}

export function applyAccent(accent: AccentColorId, root: HTMLElement = document.documentElement): void {
  root.dataset.accent = accent;
}

export function applyStandby(active: boolean, root: HTMLElement = document.documentElement): void {
  if (active) {
    root.dataset.standby = 'true';
  } else {
    delete root.dataset.standby;
  }
}
