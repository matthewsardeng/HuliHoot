import { useEffect, useState, type ReactNode } from 'react';
import type { HootController, ThemeMode } from '../contracts';
import '../styles/ui.css';
import { ListenInstrument } from './components/ListenInstrument';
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

export function HootShell({ controller }: HootShellProps) {
  const snapshot = useHootSnapshot(controller);
  const { actions } = controller;
  const [storedTheme, setStoredTheme] = useState<ThemeMode | null>(readStoredTheme);
  const theme = storedTheme ?? systemTheme();
  const [, setPanel] = useState<HootPanel>(null);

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
        </main>
        <footer className="hoot-muted hoot-small px-2">
          <p className="m-0">Sound is checked on this device and never recorded or uploaded.</p>
          <p className="m-0 mt-1">Hoot helps you notice sounds. It does not replace a smoke or fire alarm.</p>
        </footer>
      </div>
    </div>
  );
}
