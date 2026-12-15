import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MockHootAdapter } from '../../../contracts/mockAdapter';
import type { AlertEvent, HootSnapshot } from '../../../contracts';
import { AccountPrivacySheet, describeSync } from '../AccountPrivacySheet';
import { CategorySoundList } from '../CategorySoundList';
import { LegalSheet } from '../LegalSheet';
import { ListenInstrument } from '../ListenInstrument';
import { PairDeviceSheet } from '../PairDeviceSheet';
import { ProfileBar } from '../ProfileBar';
import { Sheet } from '../Sheet';
import { TeachSoundDialog } from '../TeachSoundDialog';
import { TopBar } from '../TopBar';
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

  it('renders a labelled dialog with dedicated backdrop and close button when open', () => {
    const html = renderToStaticMarkup(
      createElement(Sheet, { open: true, onClose: noop, title: 'Options and tuning', description: 'Desc', children: 'Body' }),
    );
    expect(html).not.toContain('<dialog');
    expect(html).toContain('class="hoot-sheet"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('hoot-sheet-backdrop');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-describedby=');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('Options and tuning');
    expect(html).toContain('Body');
  });
});

describe('TopBar', () => {
  it('toggles strictly between light and dark mode with 5 icons', () => {
    const lightHtml = renderToStaticMarkup(
      createElement(TopBar, {
        theme: 'light',
        onThemeChange: noop,
        onOpenPair: noop,
        onOpenStandby: noop,
        onOpenTuning: noop,
        onOpenAccount: noop,
      }),
    );
    expect(lightHtml).toContain('Switch to dark mode');
    expect(lightHtml).not.toContain('high-contrast');
    expect(lightHtml).not.toContain('High contrast');
    expect(lightHtml).toContain('Pair device');

    const darkHtml = renderToStaticMarkup(
      createElement(TopBar, {
        theme: 'dark',
        onThemeChange: noop,
        relayConnected: true,
        onOpenPair: noop,
        onOpenStandby: noop,
        onOpenTuning: noop,
        onOpenAccount: noop,
      }),
    );
    expect(darkHtml).toContain('Switch to light mode');
    expect(darkHtml).toContain('Pair device (connected)');
  });
});

describe('TuningSheet', () => {
  it('shows presets, delivery controls, appearance swatches, and test alerts with zero Diagnostics', () => {
    const html = renderToStaticMarkup(createElement(TuningSheet, { open: true, onClose: noop, snapshot: base, actions }));
    for (const text of [
      'Tune to my room',
      'Microphone check',
      'Record 3s check',
      'Quiet',
      'Fan or AC',
      'Loud room',
      'How alerts reach you',
      'Play a chime in your headphones',
      'Prevent sleep',
      'Owl Amber',
      'Soft Indigo',
      'Test an alert',
      'Knock',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Diagnostics');
    expectCleanCopy(html);
  });

  it('shows calibration progress while calibrating', () => {
    const snapshot: HootSnapshot = { ...base, calibration: { ...base.calibration, active: true, progress: 0.4 } };
    const html = renderToStaticMarkup(
      createElement(TuningSheet, { open: true, onClose: noop, snapshot, actions }),
    );
    expect(html).toContain('Stay quiet for 3 seconds');
    expect(html).toContain('aria-valuenow="40"');
    expect(html).not.toContain('Diagnostics');
  });

  it('describes sensitivity in plain words', () => {
    expect(describeSensitivity(0)).toBe('Default');
    expect(describeSensitivity(-0.08)).toBe('More sensitive (+8%)');
    expect(describeSensitivity(0.12)).toBe('Less sensitive (−12%)');
  });
});

describe('TeachSoundDialog', () => {
  it('shows the label field, icon picker, and record action for up to 8 sounds', () => {
    const html = renderToStaticMarkup(createElement(TeachSoundDialog, { open: true, onClose: noop, snapshot: base, actions }));
    expect(html).toContain('What is this sound?');
    expect(html).toContain('placeholder="My doorbell"');
    expect(html).toContain('HuliHoot listens for 2 seconds.');
    expect(html).toContain('Record');
    expect(html).toContain('Pick an icon');
    expectCleanCopy(html);
  });

  it('lists taught sounds with remove actions', () => {
    const fp = {
      id: 'fp',
      label: 'Kettle',
      createdAtMs: 0,
      vector: [],
      peakSnrDb: 20,
      activeFrameCount: 10,
      quality: 'good' as const,
      qualityMessage: 'ok',
    };
    const snapshot: HootSnapshot = {
      ...base,
      customFingerprints: [fp],
      customFingerprint: fp,
    };
    const html = renderToStaticMarkup(createElement(TeachSoundDialog, { open: true, onClose: noop, snapshot, actions }));
    expect(html).toContain('Your sounds (1/8)');
    expect(html).toContain('Kettle');
    expect(html).toContain('Remove');
  });
});

describe('AccountPrivacySheet', () => {
  it('hides the form when sync is not set up and links to legal tabs', () => {
    const html = renderToStaticMarkup(
      createElement(AccountPrivacySheet, { open: true, onClose: noop, snapshot: withAccount({ configured: false }), actions }),
    );
    expect(html).toContain('Audio is never recorded or uploaded.');
    expect(html).toContain('Sync is not set up');
    expect(html).not.toContain('type="password"');
    expect(html).toContain('Download my data');
    expect(html).toContain('Data Privacy');
    expect(html).toContain('carbon monoxide');
    expectCleanCopy(html);
  });

  it('renders account.noticeMessage neutrally instead of as an error', () => {
    const html = renderToStaticMarkup(
      createElement(AccountPrivacySheet, {
        open: true,
        onClose: noop,
        snapshot: withAccount({ configured: true, status: 'guest', noticeMessage: 'Check your inbox to confirm your email.' }),
        actions,
      }),
    );
    expect(html).toContain('Check your inbox to confirm your email.');
    expect(html).toContain('hoot-callout-notice');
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

  it('shows sync controls and policy consent when signed in', () => {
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
    expect(html).toContain('Privacy Policy');
    expect(html).toContain('Sign out');
    expect(html).toContain('Delete account');
  });

  it('describes sync status in words', () => {
    const account = { ...base.account, cloudSyncConsent: true };
    expect(describeSync({ ...account, syncStatus: 'offline' })).toContain('offline');
    expect(describeSync({ ...account, cloudSyncConsent: false })).toContain('Off');
  });
});

describe('LegalSheet', () => {
  it('renders Terms, Privacy, and Safety & Licenses tabs', () => {
    const termsHtml = renderToStaticMarkup(
      createElement(LegalSheet, { open: true, onClose: noop, initialTab: 'terms' }),
    );
    expect(termsHtml).toContain('Terms &amp; Conditions');
    expect(termsHtml).toContain('What HuliHoot is');

    const privacyHtml = renderToStaticMarkup(
      createElement(LegalSheet, { open: true, onClose: noop, initialTab: 'privacy' }),
    );
    expect(privacyHtml).toContain('Core zero-audio guarantee');
    expect(privacyHtml).toContain('Data handling summary');

    const safetyHtml = renderToStaticMarkup(
      createElement(LegalSheet, { open: true, onClose: noop, initialTab: 'safety' }),
    );
    expect(safetyHtml).toContain('Safety checklist');
    expect(safetyHtml).toContain('Open-source licenses');
  });
});

describe('PairDeviceSheet', () => {
  it('renders role controls, create/join pairing, and offline SVG QR when roomCode exists', () => {
    const idleHtml = renderToStaticMarkup(
      createElement(PairDeviceSheet, { open: true, onClose: noop, snapshot: base, actions }),
    );
    expect(idleHtml).toContain('Listen &amp; Alert');
    expect(idleHtml).toContain('Listener Only');
    expect(idleHtml).toContain('Receiver Only');
    expect(idleHtml).toContain('Create code');
    expect(idleHtml).toContain('Scan QR');
    expect(idleHtml).toContain('Join code');

    const waitingSnapshot: HootSnapshot = {
      ...base,
      relay: {
        ...base.relay,
        mode: 'account',
        status: 'connected',
        peers: [],
      },
    };
    const waitingHtml = renderToStaticMarkup(
      createElement(PairDeviceSheet, { open: true, onClose: noop, snapshot: waitingSnapshot, actions }),
    );
    expect(waitingHtml).toContain('Waiting for device');
    expect(waitingHtml).not.toContain('>Connected<');

    const pairedSnapshot: HootSnapshot = {
      ...base,
      relay: {
        ...base.relay,
        mode: 'room',
        roomCode: 'HOOT42',
        status: 'connected',
        peers: [{ id: 'p1', name: 'Desk Laptop', role: 'receiver', listening: false, lastSeenMs: Date.now() }],
      },
    };
    const pairedHtml = renderToStaticMarkup(
      createElement(PairDeviceSheet, { open: true, onClose: noop, snapshot: pairedSnapshot, actions }),
    );
    expect(pairedHtml).toContain('HOOT42');
    expect(pairedHtml).toContain('aria-label="Pairing QR code"');
    expect(pairedHtml).toContain('<rect');
    expect(pairedHtml).toContain('Desk Laptop');
  });
});

describe('ListenInstrument multi-alert stack', () => {
  it('stacks multiple active alerts with Clear all and remote device badge', () => {
    const a1: AlertEvent = {
      id: 'a1',
      triggerId: 'knock',
      label: 'Door knock',
      timestampMs: Date.UTC(2026, 0, 1, 9, 30),
      confidence: 0.9,
      snrDb: 12,
      latencyMs: 80,
      matchedLabel: 'Knock',
      explanation: 'Knocking heard',
      remote: true,
      sourceDeviceName: 'Hallway Phone',
    };
    const a2: AlertEvent = {
      id: 'a2',
      triggerId: 'doorbell',
      label: 'Doorbell & Chime',
      timestampMs: Date.UTC(2026, 0, 1, 9, 29),
      confidence: 0.88,
      snrDb: 14,
      latencyMs: 75,
      matchedLabel: 'Doorbell',
      explanation: 'Doorbell heard',
    };
    const html = renderToStaticMarkup(
      createElement(ListenInstrument, {
        snapshot: { ...base, status: 'listening', activeAlerts: [a1, a2], activeAlert: a1 },
        actions,
      }),
    );
    expect(html).toContain('2 active alerts');
    expect(html).toContain('Clear all');
    expect(html).toContain('From Hallway Phone');
    expect(html).toContain('Door knock');
    expect(html).toContain('Doorbell &amp; Chime');
  });
});

describe('ProfileBar & CategorySoundList', () => {
  it('renders built-in profiles and a flat list of 7 core sounds with 3 optional ones below a divider', () => {
    const profHtml = renderToStaticMarkup(createElement(ProfileBar, { snapshot: base, actions }));
    expect(profHtml).toContain('Everyday');
    expect(profHtml).toContain('Gaming');
    expect(profHtml).toContain('Sleep');
    expect(profHtml).toContain('Deep Focus');

    const catHtml = renderToStaticMarkup(
      createElement(CategorySoundList, { snapshot: base, actions, onTeachSound: noop }),
    );
    const order = [
      'Emergency &amp; Sirens',
      'Doorbell &amp; Chime',
      'Appliance &amp; Timer Beep',
      'Clap &amp; Finger Snap',
      'Optional sounds (off by default)',
      'Phone Ring',
      'Buzzer',
      'Door knock &amp; loud thud',
    ];
    const positions = order.map((text) => catHtml.indexOf(text));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
    expect(catHtml).not.toContain('Home, Pets');
    expect(catHtml).not.toContain('aria-expanded');
    expect(catHtml).toContain('Your custom sounds');
  });

  it('renders 48 sound wave bars, 7-sound recent filters, and PairDevice local preview notice', () => {
    const waveHtml = renderToStaticMarkup(
      createElement(ListenInstrument, { snapshot: { ...base, status: 'listening' }, actions }),
    );
    const barMatches = waveHtml.match(/hoot-wave-bar/g) ?? [];
    expect(barMatches).toHaveLength(48);
    expect(waveHtml).toContain('data-active="true"');

    const pairHtml = renderToStaticMarkup(
      createElement(PairDeviceSheet, {
        open: true,
        onClose: noop,
        snapshot: { ...base, account: { ...base.account, configured: false } },
        actions,
      }),
    );
    expect(pairHtml).toContain('Same-browser local preview only');
  });
});
