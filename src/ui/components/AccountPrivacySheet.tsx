import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { AccountState, HootActions, HootSnapshot } from '../../contracts';
import { readDemoAccountConfig, type DemoAccountConfig } from '../../supabase/client';
import { formatTime } from '../copy';
import { HootIcon } from '../icons/HootIcon';
import type { LegalTab } from './LegalSheet';
import { Sheet } from './Sheet';

export interface AccountPrivacySheetProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
  onOpenLegal?: (tab: LegalTab) => void;
}

type AuthMode = 'sign_in' | 'sign_up';

export function describeSync(account: AccountState): string {
  if (!account.cloudSyncConsent) return 'Off. Alert history stays on this device.';
  switch (account.syncStatus) {
    case 'syncing':
      return 'Saving your alert history now.';
    case 'synced':
      return account.lastSyncedAtMs ? `Up to date as of ${formatTime(account.lastSyncedAtMs)}.` : 'Up to date.';
    case 'offline':
      return 'You are offline. HuliHoot will catch up when you are back online.';
    case 'error':
      return 'Could not save just now. HuliHoot will try again.';
    default:
      return 'On. Waiting to save your alert history.';
  }
}

function downloadText(text: string, filename: string) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AccountPrivacySheet({
  open,
  onClose,
  snapshot,
  actions,
  onOpenLegal,
}: AccountPrivacySheetProps) {
  const { account } = snapshot;
  const authenticated = account.status === 'authenticated';
  const demoAccount = readDemoAccountConfig();
  const isDemoAccount = Boolean(
    authenticated &&
      demoAccount &&
      account.email &&
      account.email.toLowerCase() === demoAccount.email.toLowerCase(),
  );
  const [sessionEpoch, setSessionEpoch] = useState(0);

  useEffect(() => {
    if (open) {
      setSessionEpoch((n) => n + 1);
    }
  }, [open]);

  return (
    <Sheet open={open} onClose={onClose} title="Account and privacy">
      <section className="hoot-sheet-section">
        <p className="m-0">
          HuliHoot checks sound on this device. Audio is never recorded or uploaded. An account is optional.
        </p>
      </section>

      <section className="hoot-sheet-section" aria-labelledby="hoot-account-title">
        <h3 id="hoot-account-title" className="hoot-section-title">
          Account
        </h3>
        {account.noticeMessage ? (
          <div role="status" className="hoot-callout hoot-callout-notice flex items-start justify-between gap-2">
            <p className="hoot-small m-0">{account.noticeMessage}</p>
            <button
              type="button"
              className="hoot-icon-btn"
              aria-label="Dismiss notice"
              onClick={actions.clearAccountNotice}
            >
              <HootIcon name="close" size={16} />
            </button>
          </div>
        ) : null}
        {!account.configured ? (
          <p className="hoot-muted hoot-small m-0">
            Sync is not set up for this copy of HuliHoot, so there is nothing to sign in to. Everything stays on this
            device.
          </p>
        ) : authenticated ? (
          <SignedIn account={account} actions={actions} onOpenLegal={onOpenLegal} />
        ) : (
          <AuthForm
            account={account}
            actions={actions}
            demoAccount={demoAccount}
            onOpenLegal={onOpenLegal}
          />
        )}
      </section>

      <section className="hoot-sheet-section" aria-labelledby="hoot-data-title">
        <div>
          <h3 id="hoot-data-title" className="hoot-section-title">
            Your data
          </h3>
          <p className="hoot-muted hoot-small m-0 mt-1">
            A file with your settings and alert history. It never contains audio.
          </p>
        </div>
        <ExportButton key={`export-${sessionEpoch}`} actions={actions} />
        {authenticated ? (
          <>
            <ConfirmAction
              key={`logs-${sessionEpoch}`}
              label="Delete cloud alert history"
              doneMessage="Cloud alert history deleted."
              onConfirm={actions.deleteCloudLogs}
            />
            {isDemoAccount ? (
              <p className="hoot-muted hoot-small m-0">
                Presentation demo account cannot be deleted.
              </p>
            ) : (
              <ConfirmAction
                key={`acct-${sessionEpoch}`}
                label="Delete account"
                doneMessage="Account deleted."
                onConfirm={actions.deleteAccount}
              />
            )}
          </>
        ) : null}
      </section>

      <section className="hoot-sheet-section" aria-labelledby="hoot-legal-links-title">
        <h3 id="hoot-legal-links-title" className="hoot-section-title">
          Terms, privacy and safety
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="hoot-btn hoot-btn-compact"
            onClick={() => onOpenLegal?.('terms')}
          >
            <HootIcon name="document" size={16} style={{ color: 'var(--hoot-accent)' }} />
            Terms
          </button>
          <button
            type="button"
            className="hoot-btn hoot-btn-compact"
            onClick={() => onOpenLegal?.('privacy')}
          >
            <HootIcon name="shield" size={16} style={{ color: 'var(--hoot-accent)' }} />
            Data Privacy
          </button>
          <button
            type="button"
            className="hoot-btn hoot-btn-compact"
            onClick={() => onOpenLegal?.('safety')}
          >
            <HootIcon name="scale" size={16} style={{ color: 'var(--hoot-accent)' }} />
            Safety & Licenses
          </button>
        </div>
        <p className="hoot-muted hoot-small m-0">
          HuliHoot helps you notice sounds. It does not replace a smoke, fire or carbon monoxide alarm.
        </p>
      </section>
    </Sheet>
  );
}

function AuthForm({
  account,
  actions,
  demoAccount,
  onOpenLegal,
}: {
  account: AccountState;
  actions: HootActions;
  demoAccount: DemoAccountConfig | null;
  onOpenLegal?: (tab: LegalTab) => void;
}) {
  const [mode, setMode] = useState<AuthMode>('sign_in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const emailId = useId();
  const passwordId = useId();
  const passwordHintId = useId();
  const termsId = useId();
  const errorId = useId();
  const busy = account.status === 'signing_in';
  const signUp = mode === 'sign_up';
  const error = account.errorMessage ?? localError;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) {
      setLocalError('Enter your email and password.');
      return;
    }
    if (signUp && !acceptedTerms) {
      setLocalError('Please accept the Terms and Privacy Policy to create an account.');
      return;
    }
    setLocalError(null);
    try {
      if (signUp) await actions.signUpWithEmail(email.trim(), password);
      else await actions.signInWithEmail(email.trim(), password);
    } catch {
      setLocalError(signUp ? 'Could not create the account. Try again.' : 'Could not sign in. Try again.');
    }
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate aria-describedby={error ? errorId : undefined}>
      <p className="hoot-muted hoot-small m-0">
        Sign in to keep your alert history across devices. You can keep using HuliHoot without one.
      </p>
      <div className="hoot-field">
        <label htmlFor={emailId}>Email</label>
        <input
          id={emailId}
          className="hoot-input"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          spellCheck={false}
          required
          value={email}
          disabled={busy}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div className="hoot-field">
        <label htmlFor={passwordId}>Password</label>
        <input
          id={passwordId}
          className="hoot-input"
          type="password"
          name="password"
          autoComplete={signUp ? 'new-password' : 'current-password'}
          minLength={signUp ? 6 : undefined}
          required
          value={password}
          disabled={busy}
          aria-describedby={signUp ? passwordHintId : undefined}
          onChange={(event) => setPassword(event.target.value)}
        />
        {signUp ? (
          <p id={passwordHintId} className="hoot-muted hoot-small m-0">
            At least 6 characters.
          </p>
        ) : null}
      </div>

      {signUp ? (
        <label htmlFor={termsId} className="flex cursor-pointer items-start gap-2 hoot-small">
          <input
            id={termsId}
            type="checkbox"
            checked={acceptedTerms}
            disabled={busy}
            onChange={(event) => {
              setAcceptedTerms(event.target.checked);
              if (event.target.checked) setLocalError(null);
            }}
            style={{ accentColor: 'var(--hoot-accent)', width: 18, height: 18, marginTop: 2, flex: 'none' }}
          />
          <span>
            I accept the{' '}
            <button
              type="button"
              className="hoot-link-btn"
              style={{ minHeight: 'auto', paddingInline: 0 }}
              onClick={() => onOpenLegal?.('terms')}
            >
              Terms
            </button>{' '}
            &amp;{' '}
            <button
              type="button"
              className="hoot-link-btn"
              style={{ minHeight: 'auto', paddingInline: 0 }}
              onClick={() => onOpenLegal?.('privacy')}
            >
              Privacy Policy
            </button>
          </span>
        </label>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="hoot-error-text hoot-small m-0">
          {error}
        </p>
      ) : null}
      <button type="submit" className="hoot-btn hoot-btn-primary hoot-btn-block" disabled={busy}>
        {busy ? (signUp ? 'Creating account' : 'Signing in') : signUp ? 'Create account' : 'Sign in'}
      </button>
      <button
        type="button"
        className="hoot-btn hoot-btn-quiet hoot-btn-block"
        disabled={busy}
        onClick={() => {
          setMode(signUp ? 'sign_in' : 'sign_up');
          setLocalError(null);
        }}
      >
        {signUp ? 'Have an account? Sign in' : 'New here? Create an account'}
      </button>
      {demoAccount ? (
        <div className="flex flex-col gap-1 pt-1">
          <button
            type="button"
            className="hoot-btn hoot-btn-block"
            disabled={busy}
            onClick={() => {
              setLocalError(null);
              void actions.signInWithEmail(demoAccount.email, demoAccount.password, {
                autoEnableSync: true,
              });
            }}
          >
            <HootIcon name="spark" size={17} style={{ color: 'var(--hoot-accent)' }} />
            Try demo account
          </button>
          <p className="hoot-muted hoot-xs m-0 text-center">
            Presentation account ({demoAccount.email})
          </p>
        </div>
      ) : null}
    </form>
  );
}

function SignedIn({
  account,
  actions,
  onOpenLegal,
}: {
  account: AccountState;
  actions: HootActions;
  onOpenLegal?: (tab: LegalTab) => void;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [syncPending, setSyncPending] = useState(false);
  const [syncPolicyAccepted, setSyncPolicyAccepted] = useState(account.cloudSyncConsent);
  const switchId = useId();
  const detailId = useId();
  const consentId = useId();

  const toggleSync = async (enabled: boolean) => {
    if (enabled && !syncPolicyAccepted) return;
    setSyncPending(true);
    try {
      await actions.setCloudSyncConsent(enabled);
    } finally {
      setSyncPending(false);
    }
  };

  const signOut = async () => {
    setSigningOut(true);
    try {
      await actions.signOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0">
        Signed in as <span className="font-semibold">{account.email}</span>
      </p>

      {!account.cloudSyncConsent ? (
        <label htmlFor={consentId} className="flex cursor-pointer items-start gap-2 hoot-small">
          <input
            id={consentId}
            type="checkbox"
            checked={syncPolicyAccepted}
            onChange={(event) => setSyncPolicyAccepted(event.target.checked)}
            style={{ accentColor: 'var(--hoot-accent)', width: 18, height: 18, marginTop: 2, flex: 'none' }}
          />
          <span>
            I accept the{' '}
            <button
              type="button"
              className="hoot-link-btn"
              style={{ minHeight: 'auto', paddingInline: 0 }}
              onClick={() => onOpenLegal?.('terms')}
            >
              Terms
            </button>{' '}
            &amp;{' '}
            <button
              type="button"
              className="hoot-link-btn"
              style={{ minHeight: 'auto', paddingInline: 0 }}
              onClick={() => onOpenLegal?.('privacy')}
            >
              Privacy Policy
            </button>{' '}
            for optional cloud metadata sync.
          </span>
        </label>
      ) : null}

      <div className="hoot-row px-0">
        <div className="hoot-row-text">
          <label htmlFor={switchId} className="hoot-row-title block cursor-pointer">
            Sync alert history (never audio)
          </label>
          <div id={detailId} className="hoot-row-detail" aria-live="polite">
            {describeSync(account)}
          </div>
        </div>
        <label className="hoot-switch-hit" htmlFor={switchId}>
          <input
            id={switchId}
            type="checkbox"
            role="switch"
            className="hoot-switch"
            checked={account.cloudSyncConsent}
            disabled={syncPending || (!account.cloudSyncConsent && !syncPolicyAccepted)}
            aria-describedby={detailId}
            onChange={(event) => void toggleSync(event.target.checked)}
          />
        </label>
      </div>
      {account.errorMessage ? (
        <p role="alert" className="hoot-error-text hoot-small m-0">
          {account.errorMessage}
        </p>
      ) : null}
      <button type="button" className="hoot-btn hoot-btn-block" onClick={signOut} disabled={signingOut}>
        {signingOut ? 'Signing out' : 'Sign out'}
      </button>
    </div>
  );
}

function ExportButton({ actions }: { actions: HootActions }) {
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');

  const exportData = async () => {
    setState('working');
    try {
      const json = await actions.exportUserData();
      downloadText(json, 'hulihoot-data.json');
      setState('done');
    } catch {
      setState('error');
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="hoot-btn hoot-btn-block" onClick={exportData} disabled={state === 'working'}>
        <HootIcon name="download" size={18} style={{ color: 'var(--hoot-accent)' }} />
        {state === 'working' ? 'Preparing your data' : 'Download my data'}
      </button>
      <p className="hoot-small m-0" aria-live="polite">
        {state === 'done' ? <span className="hoot-muted">Saved as hulihoot-data.json.</span> : null}
        {state === 'error' ? <span className="hoot-error-text">Could not prepare the file. Try again.</span> : null}
      </p>
    </div>
  );
}

interface ConfirmActionProps {
  label: string;
  doneMessage: string;
  onConfirm: () => Promise<void>;
}

function ConfirmAction({ label, doneMessage, onConfirm }: ConfirmActionProps) {
  const [state, setState] = useState<'idle' | 'confirming' | 'working' | 'done' | 'error'>('idle');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const promptId = useId();

  useEffect(() => {
    if (state === 'confirming') cancelRef.current?.focus();
    if (state === 'idle' && returnFocus.current) {
      returnFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [state]);

  const confirm = async () => {
    setState('working');
    try {
      await onConfirm();
      setState('done');
    } catch {
      setState('error');
    }
  };

  if (state === 'confirming' || state === 'working') {
    return (
      <div className="hoot-callout hoot-callout-danger flex flex-col gap-3" role="group" aria-labelledby={promptId}>
        <p id={promptId} className="m-0">
          <span className="font-semibold">{label}?</span> Are you sure? This cannot be undone.
        </p>
        <div className="hoot-alert-actions" style={{ marginBlockStart: 0 }}>
          <button
            type="button"
            className="hoot-btn hoot-btn-danger"
            onClick={confirm}
            disabled={state === 'working'}
          >
            {state === 'working' ? 'Deleting' : 'Confirm'}
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="hoot-btn"
            disabled={state === 'working'}
            onClick={() => {
              returnFocus.current = true;
              setState('idle');
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        ref={triggerRef}
        type="button"
        className="hoot-btn hoot-btn-danger hoot-btn-block"
        onClick={() => setState('confirming')}
      >
        {label}
      </button>
      <p className="hoot-small m-0" aria-live="polite">
        {state === 'done' ? <span className="hoot-muted">{doneMessage}</span> : null}
        {state === 'error' ? <span className="hoot-error-text">Could not finish. Try again.</span> : null}
      </p>
    </div>
  );
}
