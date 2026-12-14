import { MockHootAdapter, type HootController, type ThemeMode } from '../contracts';

export function isMockPreview(search: string = window.location.search): boolean {
  return new URLSearchParams(search).has('mock');
}

export function createPreviewController(): HootController {
  return new MockHootAdapter();
}

export function applyTheme(mode: ThemeMode | null, root: HTMLElement = document.documentElement): void {
  if (mode) {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
}

export function applyStandby(active: boolean, root: HTMLElement = document.documentElement): void {
  if (active) {
    root.dataset.standby = 'true';
  } else {
    delete root.dataset.standby;
  }
}
