import QRCode from 'qrcode';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { DeviceRole, HootActions, HootSnapshot } from '../../contracts';
import { normalizeRoomCode } from '../../relay/deviceRelay';
import { HootIcon } from '../icons/HootIcon';
import { QrCodeScanner } from './QrCodeScanner';
import { Sheet } from './Sheet';

export interface PairDeviceSheetProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
  initialJoinCode?: string;
}

const ROLE_OPTIONS: readonly { value: DeviceRole; label: string; detail: string }[] = [
  { value: 'both', label: 'Listen & Alert', detail: 'Listens with mic and shows alerts' },
  { value: 'listener', label: 'Listener Only', detail: 'Sends alerts to paired screens' },
  { value: 'receiver', label: 'Receiver Only', detail: 'Receives alerts without using mic' },
];

function OfflineQrSvg({ value, size = 180 }: { value: string; size?: number }) {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const cells: Array<{ x: number; y: number }> = [];
      for (let y = 0; y < count; y++) {
        for (let x = 0; x < count; x++) {
          if (qr.modules.get(x, y)) {
            cells.push({ x, y });
          }
        }
      }
      return { count, cells };
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) return null;
  const quiet = 2;
  const viewSize = matrix.count + quiet * 2;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      width={size}
      height={size}
      role="img"
      aria-label="Pairing QR code"
      shapeRendering="crispEdges"
    >
      <rect width={viewSize} height={viewSize} fill="#ffffff" />
      {matrix.cells.map((cell) => (
        <rect
          key={`${cell.x}-${cell.y}`}
          x={cell.x + quiet}
          y={cell.y + quiet}
          width={1}
          height={1}
          fill="#111110"
        />
      ))}
    </svg>
  );
}

export function PairDeviceSheet({
  open,
  onClose,
  snapshot,
  actions,
  initialJoinCode = '',
}: PairDeviceSheetProps) {
  const { relay, account } = snapshot;
  const [joinCode, setJoinCode] = useState(initialJoinCode);
  const [deviceNameDraft, setDeviceNameDraft] = useState(relay.deviceName);
  const isEditingNameRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [scanningQr, setScanningQr] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const deviceNameId = useId();
  const muteId = useId();
  const joinId = useId();
  const autoPairId = useId();

  useEffect(() => {
    if (initialJoinCode) {
      setJoinCode(initialJoinCode.toUpperCase());
    }
  }, [initialJoinCode]);

  useEffect(() => {
    if (open) {
      setDeviceNameDraft(relay.deviceName);
      isEditingNameRef.current = false;
    } else {
      setCopied(false);
      setScanningQr(false);
      setLocalError(null);
    }
  }, [open, relay.deviceName]);

  useEffect(() => {
    if (relay.roomCode) {
      setScanningQr(false);
    }
  }, [relay.roomCode]);

  useEffect(() => {
    if (!isEditingNameRef.current) {
      setDeviceNameDraft(relay.deviceName);
    }
  }, [relay.deviceName]);

  const commitDeviceName = () => {
    const clean = deviceNameDraft.trim() || 'This Device';
    setDeviceNameDraft(clean);
    if (clean !== relay.deviceName) {
      actions.setRelayDeviceName(clean);
    }
  };

  const handleClose = () => {
    commitDeviceName();
    onClose();
  };

  const pairUrl = useMemo(() => {
    if (!relay.roomCode) return '';
    if (typeof window === 'undefined') return `?pair=${relay.roomCode}`;
    const url = new URL(window.location.href);
    url.search = `?pair=${encodeURIComponent(relay.roomCode)}`;
    return url.toString();
  }, [relay.roomCode]);

  const handleCreateCode = async () => {
    if (!snapshot.isOnline && account.configured) {
      setLocalError('You appear to be offline. Reconnect to pair across devices.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await actions.createRelayRoom();
    } catch {
      setLocalError('Could not create a pairing code right now.');
    } finally {
      setBusy(false);
    }
  };

  const joinCodeValue = async (rawCode: string) => {
    if (!snapshot.isOnline && account.configured) {
      setLocalError('You appear to be offline. Reconnect to pair across devices.');
      return;
    }
    const clean = normalizeRoomCode(rawCode);
    if (!clean) {
      setLocalError('Enter a valid 6-character pairing code.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await actions.joinRelayRoom(clean);
      setJoinCode('');
    } catch {
      setLocalError('Could not join that pairing code. Check the code and try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinCode = async (event: FormEvent) => {
    event.preventDefault();
    await joinCodeValue(joinCode);
  };

  const handleQrDetected = (code: string) => {
    setScanningQr(false);
    setJoinCode(code);
    void joinCodeValue(code);
  };

  const copyPairLink = async () => {
    if (!pairUrl) return;
    try {
      await navigator.clipboard.writeText(pairUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const error = relay.errorMessage ?? localError;
  const signedIn = account.status === 'authenticated';
  const activeName = deviceNameDraft.trim() || relay.deviceName || 'this device';
  const showMuteToggle = relay.role !== 'receiver';
  const hasConnectedPeers = relay.peers.length > 0;
  const connectionBadgeLabel = hasConnectedPeers
    ? 'Connected'
    : relay.status === 'connecting'
      ? 'Connecting'
      : relay.status === 'connected'
        ? 'Waiting for device'
        : relay.status === 'local_only'
          ? 'Local preview'
          : 'Not connected';
  const connectionBadgeClass = hasConnectedPeers
    ? 'hoot-badge hoot-badge-success'
    : 'hoot-badge hoot-badge-muted';

  return (
    <Sheet
      open={open}
      onClose={handleClose}
      title="Pair device"
      description="Relay alerts between your phone and computer with end-to-end encryption. Audio is never sent."
    >
      {/* Cloud relay availability notice when Supabase is not configured */}
      {!account.configured || relay.status === 'local_only' ? (
        <div className="hoot-callout hoot-callout-notice" role="status">
          <p className="m-0 font-semibold">Same-browser local preview only</p>
          <p className="hoot-muted hoot-small m-0 mt-1">
            Cross-device Phone to PC pairing requires Supabase cloud relay keys on this deployment.
            Right now, pairing codes only connect tabs in the same browser on this device.
          </p>
        </div>
      ) : null}

      {/* Device Role */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-role-title">
        <h3 id="hoot-role-title" className="hoot-section-title">
          This device's role
        </h3>
        <div className="hoot-segmented" role="group" aria-label="Device role">
          {ROLE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="hoot-segmented-btn"
              aria-pressed={relay.role === opt.value}
              onClick={() => actions.setRelayRole(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="hoot-muted hoot-small m-0">
          {ROLE_OPTIONS.find((r) => r.value === relay.role)?.detail}
        </p>

        <div className="hoot-field">
          <label htmlFor={deviceNameId}>Device name</label>
          <input
            id={deviceNameId}
            type="text"
            className="hoot-input"
            maxLength={32}
            value={deviceNameDraft}
            placeholder="Living Room Phone"
            onFocus={() => {
              isEditingNameRef.current = true;
            }}
            onChange={(event) => setDeviceNameDraft(event.target.value)}
            onBlur={() => {
              isEditingNameRef.current = false;
              commitDeviceName();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        {showMuteToggle ? (
          <div className="hoot-row px-0" style={{ minHeight: 48 }}>
            <HootIcon name="bellOff" size={19} style={{ color: 'var(--hoot-accent)' }} />
            <div className="hoot-row-text">
              <label htmlFor={muteId} className="hoot-row-title block cursor-pointer">
                {relay.role === 'listener'
                  ? 'Mute alerts on this device'
                  : 'Mute alerts on this device while paired'}
              </label>
              <div className="hoot-row-detail">
                {relay.role === 'listener'
                  ? `Keep ${activeName} quiet while sending alerts to paired devices`
                  : `Send alerts from ${activeName} to paired devices without ringing here`}
              </div>
            </div>
            <label className="hoot-switch-hit" htmlFor={muteId}>
              <input
                id={muteId}
                type="checkbox"
                role="switch"
                className="hoot-switch"
                checked={relay.muteLocalWhileRelaying}
                onChange={(event) => actions.setMuteLocalWhileRelaying(event.target.checked)}
              />
            </label>
          </div>
        ) : null}
      </section>

      {/* Account Auto-Pair when signed in */}
      {signedIn ? (
        <section className="hoot-sheet-section" aria-labelledby="hoot-autopair-title">
          <div className="hoot-row px-0" style={{ minHeight: 48 }}>
            <HootIcon name="wifi" size={19} style={{ color: 'var(--hoot-accent)' }} />
            <div className="hoot-row-text">
              <label htmlFor={autoPairId} id="hoot-autopair-title" className="hoot-row-title block cursor-pointer">
                Auto-pair signed-in devices
              </label>
              <div className="hoot-row-detail">
                {relay.mode === 'room' && relay.autoPairEnabled
                  ? `Paused while in Quick Room — resumes for ${account.email} when you leave`
                  : `Automatically link devices signed into ${account.email}`}
              </div>
            </div>
            <label className="hoot-switch-hit" htmlFor={autoPairId}>
              <input
                id={autoPairId}
                type="checkbox"
                role="switch"
                className="hoot-switch"
                checked={relay.autoPairEnabled}
                onChange={(event) =>
                  actions.setRelayMode(event.target.checked ? 'account' : 'off')
                }
              />
            </label>
          </div>
        </section>
      ) : null}

      {/* Guest Pairing (Create, Scan QR, or Join Code) */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-guest-pair-title">
        <h3 id="hoot-guest-pair-title" className="hoot-section-title">
          Quick room pairing
        </h3>

        {relay.roomCode ? (
          <div className="flex flex-col gap-3">
            <div className="hoot-pair-code" aria-label={`Pairing code ${relay.roomCode}`}>
              {relay.roomCode}
            </div>
            <div className="hoot-qr-wrap">
              <OfflineQrSvg value={pairUrl} size={176} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="hoot-btn" onClick={() => void copyPairLink()}>
                <HootIcon name={copied ? 'check' : 'copy'} size={17} style={{ color: 'var(--hoot-accent)' }} />
                {copied ? 'Copied' : 'Copy link'}
              </button>
              <button
                type="button"
                className="hoot-btn hoot-btn-danger"
                onClick={actions.leaveRelayRoom}
              >
                {signedIn && relay.autoPairEnabled ? 'Leave room' : 'Disconnect'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {scanningQr ? (
              <QrCodeScanner
                onCodeDetected={handleQrDetected}
                onCancel={() => setScanningQr(false)}
              />
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className="hoot-btn hoot-btn-primary"
                  disabled={busy}
                  onClick={() => void handleCreateCode()}
                >
                  <HootIcon name="qr" size={18} />
                  {busy ? 'Creating' : 'Create code'}
                </button>
                <button
                  type="button"
                  className="hoot-btn"
                  disabled={busy}
                  onClick={() => {
                    setLocalError(null);
                    setScanningQr(true);
                  }}
                >
                  <HootIcon name="camera" size={18} style={{ color: 'var(--hoot-accent)' }} />
                  Scan QR
                </button>
              </div>
            )}

            <form onSubmit={handleJoinCode} className="flex flex-col gap-2">
              <div className="hoot-field">
                <label htmlFor={joinId}>Or join with a 6-character code</label>
                <div className="flex gap-2">
                  <input
                    id={joinId}
                    type="text"
                    className="hoot-input flex-1"
                    maxLength={8}
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder="ABC123"
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                  />
                  <button
                    type="submit"
                    className="hoot-btn"
                    style={{ whiteSpace: 'nowrap' }}
                    disabled={busy || joinCode.trim().length < 6}
                  >
                    Join code
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {error ? (
          <p role="alert" className="hoot-error-text hoot-small m-0">
            {error}
          </p>
        ) : null}
      </section>

      {/* Connected Devices */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-peers-title">
        <div className="flex items-center justify-between gap-2">
          <h3 id="hoot-peers-title" className="hoot-section-title">
            Connected devices ({relay.peers.length})
          </h3>
          <span className={connectionBadgeClass}>
            {connectionBadgeLabel}
          </span>
        </div>

        {relay.peers.length === 0 ? (
          <p className="hoot-muted hoot-small m-0">
            {relay.mode === 'account' && account.email
              ? `Waiting for another device signed into ${account.email}. Open HuliHoot on your other device and sign in to link automatically.`
              : relay.mode === 'room' && relay.roomCode
                ? `Waiting for another device to join room ${relay.roomCode}. Scan the QR code or enter the code on your other device.`
                : 'No other devices connected yet. Open HuliHoot on your other device and scan the QR code or enter the code.'}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {relay.peers.map((peer) => (
              <li key={peer.id} className="hoot-row">
                <span className="hoot-glyph">
                  <HootIcon name="smartphone" size={18} />
                </span>
                <div className="hoot-row-text">
                  <div className="hoot-row-title">{peer.name}</div>
                  <div className="hoot-row-detail">
                    {peer.role === 'listener'
                      ? 'Listener only'
                      : peer.role === 'receiver'
                        ? 'Receiver only'
                        : 'Listen & alert'}
                    {peer.listening ? ' · Listening' : ''}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          className="hoot-btn hoot-btn-block"
          onClick={() => actions.triggerSimulatedAlert('doorbell')}
        >
          <HootIcon name="play" size={18} style={{ color: 'var(--hoot-accent)' }} />
          Send test alert
        </button>
      </section>
    </Sheet>
  );
}
