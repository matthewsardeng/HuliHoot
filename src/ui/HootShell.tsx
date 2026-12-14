import { useEffect, useState, type ReactNode } from 'react';
import type { HootController, ThemeMode } from '../contracts';
import '../styles/ui.css';
import { AccountPrivacySheet } from './components/AccountPrivacySheet';
import { AlertEdgeGlow } from './components/AlertEdgeGlow';
import { TeachSoundDialog } from './components/TeachSoundDialog';
import { TuningSheet } from './components/TuningSheet';
import { InstallPrompt } from './components/InstallPrompt';
import { ListenInstrument } from './components/ListenInstrument';
import { OledStandby } from './components/OledStandby';
import { RecentAlerts } from './components/RecentAlerts';
import { TopBar } from './components/TopBar';
import { TriggerList } from './components/TriggerList';
import { applyTheme } from './devPreview';
import { useHootSnapshot } from './useHoot';

const THEME_STORAGE_KEY = 'hoot.theme';

function readStoredTheme(): ThemeMode | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' || value === 'high-contrast' ? value : null;
  } catch {
    return null;
  }
}

function systemTheme(): ThemeMode {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export type HootPanel = 'tuning' | 'teach' | 'account' | null;

interface HootShellProps {
  controller: HootController;
  diagnosticsNode?: ReactNode;
}

export function HootShell({ controller, diagnosticsNode }: HootShellProps) {
  const snapshot = useHootSnapshot(controller);
  const { actions } = controller;
  const [storedTheme, setStoredTheme] = useState<ThemeMode | null>(readStoredTheme);
  const theme = storedTheme ?? systemTheme();
  const [panel, setPanel] = useState<HootPanel>(null);
  const closePanel = () => setPanel(null);

  useEffect(() => {
    if (snapshot.standbyActive) setPanel(null);
  }, [snapshot.standbyActive]);

  useEffect(() => {
    applyTheme(storedTheme);
  }, [storedTheme]);

  const changeTheme = (next: ThemeMode) => {
    setStoredTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      return;
    }
  };

  return (
    <div className="hoot-app">
      <div className="hoot-column">
        <TopBar
          theme={theme}
          onThemeChange={changeTheme}
          onOpenStandby={() => void actions.setStandbyActive(true)}
          onOpenTuning={() => setPanel('tuning')}
          onOpenAccount={() => setPanel('account')}
        />
        <main className="flex flex-col gap-4">
          <ListenInstrument snapshot={snapshot} actions={actions} />
          <TriggerList snapshot={snapshot} actions={actions} onTeachSound={() => setPanel('teach')} />
          <RecentAlerts snapshot={snapshot} actions={actions} />
          <InstallPrompt />
        </main>
        <footer className="hoot-muted hoot-small px-2">
          <p className="m-0">Sound is checked on this device and never recorded or uploaded.</p>
          <p className="m-0 mt-1">Hoot helps you notice sounds. It does not replace a smoke or fire alarm.</p>
        </footer>
      </div>
      <TuningSheet
        open={panel === 'tuning'}
        onClose={closePanel}
        snapshot={snapshot}
        actions={actions}
        diagnosticsNode={diagnosticsNode}
      />
      <TeachSoundDialog open={panel === 'teach'} onClose={closePanel} snapshot={snapshot} actions={actions} />
      <AccountPrivacySheet open={panel === 'account'} onClose={closePanel} snapshot={snapshot} actions={actions} />
      <OledStandby snapshot={snapshot} actions={actions} />
      <AlertEdgeGlow alert={snapshot.activeAlert} />
    </div>
  );
}
