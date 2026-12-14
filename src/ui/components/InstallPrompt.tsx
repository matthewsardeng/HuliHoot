import { useEffect, useState } from 'react';
import '../../styles/standby.css';
import { HootIcon } from '../icons/HootIcon';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

const DISMISS_KEY = 'hoot.installDismissed';

type InstallMode =
  | { kind: 'hidden' }
  | { kind: 'native'; event: BeforeInstallPromptEvent }
  | { kind: 'ios' }
  | { kind: 'android-guide' };

function isAndroidBrowser(): boolean {
  return /Android/i.test(window.navigator.userAgent);
}

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === 'true';
  } catch {
    return false;
  }
}

function isStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone);
}

function isIosSafari(): boolean {
  const { userAgent, platform, maxTouchPoints } = window.navigator;
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const safari = /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/.test(userAgent);
  return ios && safari;
}

export function InstallPrompt() {
  const [mode, setMode] = useState<InstallMode>({ kind: 'hidden' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isStandalone() || readDismissed()) return;
    if (isIosSafari()) {
      setMode({ kind: 'ios' });
    } else if (isAndroidBrowser()) {
      setMode({ kind: 'android-guide' });
    }

    const onPrompt = (event: BeforeInstallPromptEvent) => {
      event.preventDefault();
      setMode({ kind: 'native', event });
    };
    const onInstalled = () => setMode({ kind: 'hidden' });

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (mode.kind === 'hidden') return null;

  const dismiss = () => {
    setMode({ kind: 'hidden' });
    try {
      window.localStorage.setItem(DISMISS_KEY, 'true');
    } catch {
      return;
    }
  };

  const install = async () => {
    if (mode.kind !== 'native') return;
    setBusy(true);
    try {
      await mode.event.prompt();
      await mode.event.userChoice;
    } finally {
      setBusy(false);
      setMode({ kind: 'hidden' });
    }
  };

  return (
    <section className="hoot-panel hoot-fade-in" aria-labelledby="hoot-install-title">
      <div className="hoot-panel-body hoot-install">
        <div>
          <h2 id="hoot-install-title" className="hoot-install-title">
            Install HuliHoot as an app
          </h2>
          <p className="hoot-muted hoot-small m-0 mt-1">
            Adds HuliHoot's own home-screen icon, standalone window, offline detection, and notification badge.
          </p>
          {mode.kind === 'ios' ? (
            <p className="hoot-small m-0 mt-2">
              To install on iPhone or iPad, tap Share, then Add to Home Screen.
            </p>
          ) : null}
          {mode.kind === 'android-guide' || mode.kind === 'native' ? (
            <p className="hoot-small m-0 mt-2">
              On Android, install from Chrome (Install app) so HuliHoot gets its own owl icon and notification badge with no browser logo.
            </p>
          ) : null}
        </div>
        <div className="hoot-install-actions">
          {mode.kind === 'native' ? (
            <button type="button" className="hoot-btn hoot-btn-primary" onClick={install} disabled={busy}>
              <HootIcon name="download" size={18} />
              Install
            </button>
          ) : null}
          <button type="button" className="hoot-btn hoot-btn-quiet" onClick={dismiss}>
            Not now
          </button>
        </div>
      </div>
    </section>
  );
}
