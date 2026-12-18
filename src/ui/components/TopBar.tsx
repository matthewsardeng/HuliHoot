import type { ThemeMode } from '../../contracts';
import { HootIcon } from '../icons/HootIcon';
import { HootLogo } from './HootLogo';

interface TopBarProps {
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  relayConnected?: boolean;
  accountSignedIn?: boolean;
  onOpenPair: () => void;
  onOpenStandby: () => void;
  onOpenTuning: () => void;
  onOpenGuide?: () => void;
  onOpenAccount: () => void;
}

export function TopBar({
  theme,
  onThemeChange,
  relayConnected = false,
  accountSignedIn = false,
  onOpenPair,
  onOpenStandby,
  onOpenTuning,
  onOpenGuide,
  onOpenAccount,
}: TopBarProps) {
  const nextTheme: ThemeMode = theme === 'light' ? 'dark' : 'light';
  const currentLabel = theme === 'light' ? 'Light mode' : 'Dark mode';
  const nextLabel = nextTheme === 'light' ? 'light mode' : 'dark mode';

  return (
    <header className="hoot-topbar">
      <h1 className="hoot-topbar-brand">
        <HootLogo size={26} style={{ color: 'var(--hoot-accent)' }} />
        <span className="truncate">HuliHoot</span>
      </h1>
      <div className="hoot-topbar-actions">
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={() => onThemeChange(nextTheme)}
          aria-label={`${currentLabel}. Switch to ${nextLabel}`}
          title={`Switch to ${nextLabel}`}
        >
          <HootIcon name={theme === 'light' ? 'sun' : 'moon'} size={21} jiggle />
        </button>
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={onOpenPair}
          aria-label={relayConnected ? 'Pair device (connected)' : 'Pair device'}
          title="Pair device"
        >
          <HootIcon name={relayConnected ? 'wifi' : 'link'} size={21} jiggle />
          {relayConnected ? <span className="hoot-icon-dot" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={onOpenStandby}
          aria-label="Desk standby screen"
          title="Desk standby screen"
        >
          <HootIcon name="smartphone" size={21} jiggle />
        </button>
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={onOpenTuning}
          aria-label="Options and room tuning"
          title="Options and room tuning"
        >
          <HootIcon name="sliders" size={21} jiggle />
        </button>
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={onOpenGuide}
          aria-label="User guide"
          title="User guide"
        >
          <HootIcon name="help" size={21} jiggle />
        </button>
        <button
          type="button"
          className="hoot-icon-btn"
          onClick={onOpenAccount}
          aria-label={accountSignedIn ? 'Account, privacy and legal (signed in)' : 'Account, privacy and legal'}
          title="Account, privacy and legal"
        >
          <HootIcon name="user" size={21} jiggle />
          {accountSignedIn ? <span className="hoot-icon-dot" aria-hidden="true" /> : null}
        </button>
      </div>
    </header>
  );
}
