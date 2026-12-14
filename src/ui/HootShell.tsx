import { useEffect, useState } from 'react';
import {
  resolveDeliveryForAlert,
  type HootController,
  type ThemeMode,
} from '../contracts';
import '../styles/ui.css';
import { AccountPrivacySheet } from './components/AccountPrivacySheet';
import { AlertEdgeGlow } from './components/AlertEdgeGlow';
import { CategorySoundList } from './components/CategorySoundList';
import { InstallPrompt } from './components/InstallPrompt';
import { LegalSheet, type LegalTab } from './components/LegalSheet';
import { ListenInstrument } from './components/ListenInstrument';
import { OledStandby } from './components/OledStandby';
import { PairDeviceSheet } from './components/PairDeviceSheet';
import { ProfileBar } from './components/ProfileBar';
import { RecentAlerts } from './components/RecentAlerts';
import { TeachSoundDialog } from './components/TeachSoundDialog';
import { TopBar } from './components/TopBar';
import { TuningSheet } from './components/TuningSheet';
import { applyAccent, applyTheme } from './devPreview';
import { HootIcon } from './icons/HootIcon';
import { useHootState } from './useHoot';

const THEME_STORAGE_KEY = 'hoot.theme';
const FOCUS_MODE_STORAGE_KEY = 'hoot.focusMode';

function readStoredTheme(): ThemeMode | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function readStoredFocusMode(): boolean {
  try {
    const value = window.localStorage.getItem(FOCUS_MODE_STORAGE_KEY);
    return value === 'false' ? false : true;
  } catch {
    return true;
  }
}

function readInitialPairCode(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('pair')?.trim().toUpperCase() ?? '';
}

export type HootPanel = 'tuning' | 'teach' | 'pair' | 'account' | 'legal' | null;

interface HootShellProps {
  controller: HootController;
}

export function HootShell({ controller }: HootShellProps) {
  const snapshot = useHootState(controller);
  const { actions } = controller;
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme() ?? 'light');
  const [focusMode, setFocusMode] = useState<boolean>(readStoredFocusMode);
  const [initialPairCode] = useState<string>(readInitialPairCode);
  const [panel, setPanel] = useState<HootPanel>(() => (initialPairCode ? 'pair' : null));
  const [legalTab, setLegalTab] = useState<LegalTab>('terms');

  const closePanel = () => setPanel(null);
  const openLegal = (tab: LegalTab) => {
    setLegalTab(tab);
    setPanel('legal');
  };

  useEffect(() => {
    if (snapshot.standbyActive) setPanel(null);
  }, [snapshot.standbyActive]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    applyAccent(snapshot.accentColor);
  }, [snapshot.accentColor]);

  const changeTheme = (next: ThemeMode) => {
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      return;
    }
  };

  const toggleFocusMode = () => {
    setFocusMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(FOCUS_MODE_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write errors in restricted browsing modes
      }
      return next;
    });
  };

  const topAlert = snapshot.activeAlerts?.[0] ?? snapshot.activeAlert;
  const topDelivery = topAlert
    ? resolveDeliveryForAlert(snapshot.delivery, snapshot.deliveryOverrides, topAlert.triggerId, topAlert.categoryId)
    : snapshot.delivery;

  return (
    <div className="hoot-app">
      <div className="hoot-column">
        <TopBar
          theme={theme}
          onThemeChange={changeTheme}
          relayConnected={snapshot.relay.status === 'connected' || snapshot.relay.peers.length > 0}
          accountSignedIn={snapshot.account.status === 'authenticated'}
          onOpenPair={() => setPanel('pair')}
          onOpenStandby={() => void actions.setStandbyActive(true)}
          onOpenTuning={() => setPanel('tuning')}
          onOpenAccount={() => setPanel('account')}
        />
        <main className="flex flex-col gap-4">
          <ListenInstrument
            snapshot={snapshot}
            actions={actions}
            controller={controller}
            onOpenPair={() => setPanel('pair')}
          />
          <button
            type="button"
            className="hoot-focus-toggle"
            data-testid="focus-mode-toggle"
            aria-expanded={!focusMode}
            onClick={toggleFocusMode}
          >
            <HootIcon
              name="chevronDown"
              size={18}
              style={{
                color: 'var(--hoot-accent)',
                transform: focusMode ? 'none' : 'rotate(180deg)',
                transition: 'transform var(--duration-fade) var(--ease-out)',
              }}
            />
            <span>{focusMode ? 'Customize sounds & history' : 'Focus mode — hide controls'}</span>
          </button>
          {!focusMode ? (
            <div className="hoot-fade-in flex flex-col gap-4">
              <ProfileBar snapshot={snapshot} actions={actions} />
              <CategorySoundList
                snapshot={snapshot}
                actions={actions}
                onTeachSound={() => setPanel('teach')}
              />
              <RecentAlerts snapshot={snapshot} actions={actions} />
            </div>
          ) : null}
          <InstallPrompt />
        </main>
        <footer className="hoot-muted hoot-small px-2">
          <p className="m-0">Sound is checked on this device and never recorded or uploaded.</p>
          <p className="m-0 mt-1">HuliHoot helps you notice sounds. It does not replace a smoke or fire alarm.</p>
          <nav className="hoot-footer-links" aria-label="Legal and privacy">
            <button type="button" className="hoot-link-btn" onClick={() => openLegal('terms')}>
              Terms
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="hoot-link-btn" onClick={() => openLegal('privacy')}>
              Privacy
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="hoot-link-btn" onClick={() => openLegal('safety')}>
              Licenses
            </button>
          </nav>
        </footer>
      </div>

      <TuningSheet
        open={panel === 'tuning'}
        onClose={closePanel}
        snapshot={snapshot}
        actions={actions}
      />
      <TeachSoundDialog
        open={panel === 'teach'}
        onClose={closePanel}
        snapshot={snapshot}
        actions={actions}
      />
      <PairDeviceSheet
        open={panel === 'pair'}
        onClose={closePanel}
        snapshot={snapshot}
        actions={actions}
        initialJoinCode={initialPairCode}
      />
      <AccountPrivacySheet
        open={panel === 'account'}
        onClose={closePanel}
        snapshot={snapshot}
        actions={actions}
        onOpenLegal={openLegal}
      />
      <LegalSheet open={panel === 'legal'} onClose={closePanel} initialTab={legalTab} />
      <OledStandby snapshot={snapshot} actions={actions} />
      <AlertEdgeGlow alert={topAlert} mode={topDelivery.visualFlash} />
    </div>
  );
}
