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

export function syncDocumentChrome(root: HTMLElement = document.documentElement): void {
  const standby = root.dataset.standby === 'true';
  const attrTheme =
    root.dataset.theme === 'dark' || root.dataset.theme === 'light'
      ? (root.dataset.theme as ThemeMode)
      : null;
  const effectiveScheme: ThemeMode = standby ? 'dark' : resolveEffectiveTheme(attrTheme);
  const themeColor = standby ? '#000000' : effectiveScheme === 'dark' ? '#111110' : '#F7F6F2';

  root.style.colorScheme = effectiveScheme;
  root.style.backgroundColor = themeColor;

  if (typeof document !== 'undefined') {
    if (document.body) {
      document.body.style.colorScheme = effectiveScheme;
      document.body.style.backgroundColor = themeColor;
    }
    const themeMeta =
      document.getElementById('hoot-theme-color') ??
      document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', themeColor);
    }
    const schemeMeta =
      document.getElementById('hoot-color-scheme') ??
      document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) {
      schemeMeta.setAttribute('content', effectiveScheme);
    }
  }
}

export function applyTheme(mode: ThemeMode | null, root: HTMLElement = document.documentElement): void {
  if (mode) {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
  syncDocumentChrome(root);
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
  syncDocumentChrome(root);
}
