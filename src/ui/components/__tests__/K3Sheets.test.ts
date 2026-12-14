import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MockHootAdapter } from '../../../contracts/mockAdapter';
import type { HootSnapshot } from '../../../contracts';
import { AccountPrivacySheet, describeSync } from '../AccountPrivacySheet';
import { Sheet } from '../Sheet';
import { TeachSoundDialog } from '../TeachSoundDialog';
import { TuningSheet, describeSensitivity } from '../TuningSheet';

const controller = new MockHootAdapter();
const base = controller.getSnapshot();
const { actions } = controller;
const noop = () => undefined;

function withAccount(patch: Partial<HootSnapshot['account']>): HootSnapshot {
  return { ...base, account: { ...base.account, ...patch } };
}

const BANNED = [/uppercase/i, /\bAI\b/, /\bsmart\b/i, /\bengine\b/i, /\bDSP\b/, /YAMNet/i, /\bdB\b/];

function expectCleanCopy(html: string) {
  for (const pattern of BANNED) expect(html).not.toMatch(pattern);
}

describe('Sheet', () => {
  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(createElement(Sheet, { open: false, onClose: noop, title: 'T', children: 'x' }));
    expect(html).toBe('');
  });

  it('renders a labelled dialog with a close button when open', () => {
    const html = renderToStaticMarkup(
      createElement(Sheet, { open: true, onClose: noop, title: 'Room tuning', description: 'Desc', children: 'Body' }),
    );
    expect(html).toContain('<dialog');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-describedby=');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('Room tuning');
    expect(html).toContain('Body');
  });
});

describe('TuningSheet', () => {
  it('shows presets, sensitivity, output and test sections', () => {
    const html = renderToStaticMarkup(createElement(TuningSheet, { open: true, onClose: noop, snapshot: base, actions }));
    for (const text of ['Tune to my room', 'Quiet', 'Fan or AC', 'Loud room', 'Reset all', 'Show on screen', 'Play a chime in your headphones', 'Test an alert', 'Door knock']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('type="range"');
    expect(html).not.toContain('Diagnostics');
    expectCleanCopy(html);
  });

  it('shows calibration progress and the diagnostics slot', () => {
    const snapshot: HootSnapshot = { ...base, calibration: { ...base.calibration, active: true, progress: 0.4 } };
    const html = renderToStaticMarkup(
      createElement(TuningSheet, { open: true, onClose: noop, snapshot, actions, diagnosticsNode: createElement('p', null, 'diag') }),
    );
    expect(html).toContain('Stay quiet for 3 seconds');
    expect(html).toContain('aria-valuenow="40"');
    expect(html).toContain('<summary>Diagnostics</summary>');
  });

  it('describes sensitivity in plain words', () => {
    expect(describeSensitivity(0)).toBe('Default');
    expect(describeSensitivity(-0.08)).toBe('More sensitive (+8%)');
    expect(describeSensitivity(0.12)).toBe('Less sensitive (−12%)');
  });
});

describe('TeachSoundDialog', () => {
  it('shows the label field and record action', () => {
    const html = renderToStaticMarkup(createElement(TeachSoundDialog, { open: true, onClose: noop, snapshot: base, actions }));
    expect(html).toContain('What is this sound?');
    expect(html).toContain('placeholder="My doorbell"');
    expect(html).toContain('Hoot listens for 2 seconds.');
    expect(html).toContain('Record');
    expect(html).not.toContain('Remove this sound');
    expectCleanCopy(html);
  });

  it('offers removal when a sound is taught', () => {
    const snapshot: HootSnapshot = {
      ...base,
      customFingerprint: {
        id: 'fp',
        label: 'Kettle',
        createdAtMs: 0,
        vector: [],
        peakSnrDb: 20,
        activeFrameCount: 10,
        quality: 'good',
        qualityMessage: 'ok',
      },
    };
    const html = renderToStaticMarkup(createElement(TeachSoundDialog, { open: true, onClose: noop, snapshot, actions }));
    expect(html).toContain('Remove this sound');
    expect(html).toContain('Kettle');
  });
});

describe('AccountPrivacySheet', () => {
  it('hides the form when sync is not set up', () => {
    const html = renderToStaticMarkup(
      createElement(AccountPrivacySheet, { open: true, onClose: noop, snapshot: withAccount({ configured: false }), actions }),
    );
    expect(html).toContain('Audio is never recorded or uploaded.');
    expect(html).toContain('Sync is not set up');
    expect(html).not.toContain('type="password"');
    expect(html).toContain('Download my data');
    expect(html).toContain('carbon monoxide');
    expectCleanCopy(html);
  });

  it('shows a labelled sign in form for guests', () => {
    const html = renderToStaticMarkup(
      createElement(AccountPrivacySheet, {
        open: true,
        onClose: noop,
        snapshot: withAccount({ configured: true, status: 'guest', errorMessage: 'Wrong password' }),
        actions,
      }),
    );
    expect(html).toContain('type="email"');
    expect(html.toLowerCase()).toContain('autocomplete="email"');
    expect(html.toLowerCase()).toContain('autocomplete="current-password"');
    expect(html).toContain('Wrong password');
    expect(html).not.toContain('Delete account');
  });

  it('shows sync controls when signed in', () => {
    const html = renderToStaticMarkup(
      createElement(AccountPrivacySheet, {
        open: true,
        onClose: noop,
        snapshot: withAccount({ configured: true, status: 'authenticated', email: 'a@b.co', cloudSyncConsent: false }),
        actions,
      }),
    );
    expect(html).toContain('a@b.co');
    expect(html).toContain('Sync alert history (never audio)');
    expect(html).toContain('Sign out');
    expect(html).toContain('Delete account');
  });

  it('describes sync status in words', () => {
    const account = { ...base.account, cloudSyncConsent: true };
    expect(describeSync({ ...account, syncStatus: 'offline' })).toContain('offline');
    expect(describeSync({ ...account, cloudSyncConsent: false })).toContain('Off');
  });
});
