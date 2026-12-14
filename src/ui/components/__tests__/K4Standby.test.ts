import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MockHootAdapter, type AlertEvent, type HootSnapshot } from '../../../contracts';
import { AlertEdgeGlow } from '../AlertEdgeGlow';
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
