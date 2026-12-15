import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MockHootAdapter, type AlertEvent, type HootSnapshot } from '../../../contracts';
import { AlertEdgeGlow } from '../AlertEdgeGlow';
import { applyStandby, applyTheme } from '../../devPreview';
import { InstallPrompt } from '../InstallPrompt';
import { OledStandby } from '../OledStandby';

const controller = new MockHootAdapter();
const base = controller.getSnapshot();
const { actions } = controller;

const alert: AlertEvent = {
  id: 'a1',
  triggerId: 'knock',
  label: 'Door knock',
  timestampMs: Date.UTC(2026, 0, 1, 9, 30),
  confidence: 0.9,
  snrDb: 12,
  latencyMs: 80,
  matchedLabel: 'Knock',
  explanation: 'Knocking heard',
};

function standby(overrides: Partial<HootSnapshot>): string {
  return renderToStaticMarkup(createElement(OledStandby, { snapshot: { ...base, ...overrides }, actions }));
}

describe('OledStandby', () => {
  it('renders nothing when standby is off', () => {
    expect(standby({ standbyActive: false })).toBe('');
  });

  it('shows a calm listening screen with wake lock state and an exit', () => {
    const html = standby({ standbyActive: true, status: 'listening', wakeLockActive: true, activeAlerts: [], activeAlert: null });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Desk standby"');
    expect(html).toContain('Listening');
    expect(html).toContain('Screen will stay on');
    expect(html).toContain('>Exit</button>');
    expect(html).not.toContain('Start listening');
  });

  it('offers to start listening when idle and warns about screen sleep', () => {
    const html = standby({ standbyActive: true, status: 'idle', wakeLockActive: false, activeAlerts: [], activeAlert: null });
    expect(html).toContain('Not listening');
    expect(html).toContain('Start listening');
    expect(html).toContain('Screen may turn off. Keep the phone plugged in.');

    const sleepOffHtml = standby({
      standbyActive: true,
      status: 'listening',
      preventSleep: false,
      wakeLockActive: false,
      activeAlerts: [],
      activeAlert: null,
    });
    expect(sleepOffHtml).toContain('Prevent sleep is off. Screen may turn off.');
  });

  it('switches to a large alert display with a dismiss control', () => {
    const html = standby({ standbyActive: true, status: 'listening', activeAlerts: [alert], activeAlert: alert });
    expect(html).toContain('Door knock');
    expect(html).toContain('Heard at');
    expect(html).toContain('Got it');
    expect(html).not.toContain('role="alert"');
  });
});

describe('AlertEdgeGlow', () => {
  it('renders nothing without an alert or when mode is off', () => {
    expect(renderToStaticMarkup(createElement(AlertEdgeGlow, { alert: null }))).toBe('');
    expect(renderToStaticMarkup(createElement(AlertEdgeGlow, { alert, mode: 'off' }))).toBe('');
  });

  it('draws a hidden edge_glow frame in unified --hoot-accent with no announcement', () => {
    const html = renderToStaticMarkup(createElement(AlertEdgeGlow, { alert, mode: 'edge_glow' }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('hoot-edge-glow');
    expect(html).toContain('var(--hoot-accent)');
    expect(html).not.toContain('aria-live');
  });

  it('supports seizure-safe full_flash mode', () => {
    const html = renderToStaticMarkup(createElement(AlertEdgeGlow, { alert, mode: 'full_flash' }));
    expect(html).toContain('hoot-full-flash');
    expect(html).toContain('aria-hidden="true"');
  });
});

describe('InstallPrompt', () => {
  it('stays hidden until the browser offers install', () => {
    expect(renderToStaticMarkup(createElement(InstallPrompt))).toBe('');
  });
});

describe('Document chrome theme & standby sync', () => {
  it('syncs data-theme, color-scheme, theme-color, and html background across Light, Dark, and Standby', () => {
    const themeMeta = { attrs: new Map<string, string>(), setAttribute(k: string, v: string) { this.attrs.set(k, v); } };
    const schemeMeta = { attrs: new Map<string, string>(), setAttribute(k: string, v: string) { this.attrs.set(k, v); } };
    const fakeRoot = {
      dataset: {} as Record<string, string | undefined>,
      style: { colorScheme: '', backgroundColor: '' },
    } as unknown as HTMLElement;
    const fakeBody = {
      style: { colorScheme: '', backgroundColor: '' },
    };

    const origDoc = globalThis.document;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: fakeBody,
        getElementById: (id: string) =>
          id === 'hoot-theme-color' ? themeMeta : id === 'hoot-color-scheme' ? schemeMeta : null,
        querySelector: () => null,
      },
    });
    try {
      applyTheme('dark', fakeRoot);
      expect(fakeRoot.dataset.theme).toBe('dark');
      expect(fakeRoot.style.colorScheme).toBe('dark');
      expect(fakeRoot.style.backgroundColor).toBe('#111110');
      expect(fakeBody.style.colorScheme).toBe('dark');
      expect(fakeBody.style.backgroundColor).toBe('#111110');
      expect(themeMeta.attrs.get('content')).toBe('#111110');
      expect(schemeMeta.attrs.get('content')).toBe('dark');

      applyTheme('light', fakeRoot);
      expect(fakeRoot.dataset.theme).toBe('light');
      expect(fakeRoot.style.colorScheme).toBe('light');
      expect(fakeRoot.style.backgroundColor).toBe('#F7F6F2');
      expect(fakeBody.style.colorScheme).toBe('light');
      expect(fakeBody.style.backgroundColor).toBe('#F7F6F2');
      expect(themeMeta.attrs.get('content')).toBe('#F7F6F2');
      expect(schemeMeta.attrs.get('content')).toBe('light');

      // Entering Desk Standby forces true OLED black #000000 + dark color-scheme
      applyStandby(true, fakeRoot);
      expect(fakeRoot.style.colorScheme).toBe('dark');
      expect(fakeRoot.style.backgroundColor).toBe('#000000');
      expect(fakeBody.style.colorScheme).toBe('dark');
      expect(fakeBody.style.backgroundColor).toBe('#000000');
      expect(themeMeta.attrs.get('content')).toBe('#000000');
      expect(schemeMeta.attrs.get('content')).toBe('dark');

      // Exiting Desk Standby restores active light theme
      applyStandby(false, fakeRoot);
      expect(fakeRoot.style.colorScheme).toBe('light');
      expect(fakeRoot.style.backgroundColor).toBe('#F7F6F2');
      expect(fakeBody.style.colorScheme).toBe('light');
      expect(fakeBody.style.backgroundColor).toBe('#F7F6F2');
      expect(themeMeta.attrs.get('content')).toBe('#F7F6F2');
      expect(schemeMeta.attrs.get('content')).toBe('light');
    } finally {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: origDoc,
      });
    }
  });
});
