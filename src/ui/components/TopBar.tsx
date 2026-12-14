import { Contrast, Moon, SlidersHorizontal, Smartphone, Sun, UserRound } from 'lucide-react';
import type { ThemeMode } from '../../contracts';
import { HootLogo } from './HootLogo';

const THEME_NEXT: Record<ThemeMode, ThemeMode> = {
  light: 'dark',
  dark: 'high-contrast',
  'high-contrast': 'light',
};

const THEME_LABEL: Record<ThemeMode, string> = {
  light: 'Light theme',
  dark: 'Dark theme',
  'high-contrast': 'High contrast theme',
};

interface TopBarProps {
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  onOpenStandby: () => void;
  onOpenTuning: () => void;
  onOpenAccount: () => void;
}

export function TopBar({ theme, onThemeChange, onOpenStandby, onOpenTuning, onOpenAccount }: TopBarProps) {
  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Contrast;
  const next = THEME_NEXT[theme];

  return (
    <header className="flex items-center gap-2" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <h1 className="m-0 flex flex-1 items-center gap-2 text-[length:var(--text-lg)] font-semibold">
        <HootLogo size={28} />
        <span>Hoot</span>
      </h1>
      <button
        type="button"
        className="hoot-icon-btn"
        onClick={() => onThemeChange(next)}
        aria-label={`${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[next].toLowerCase()}`}
        title={`Switch to ${THEME_LABEL[next].toLowerCase()}`}
      >
        <ThemeIcon size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="hoot-icon-btn"
        onClick={onOpenStandby}
        aria-label="Desk standby screen"
        title="Desk standby screen"
      >
        <Smartphone size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="hoot-icon-btn"
        onClick={onOpenTuning}
        aria-label="Room tuning"
        title="Room tuning"
      >
        <SlidersHorizontal size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="hoot-icon-btn"
        onClick={onOpenAccount}
        aria-label="Account and privacy"
        title="Account and privacy"
      >
        <UserRound size={20} aria-hidden="true" />
      </button>
    </header>
  );
}
