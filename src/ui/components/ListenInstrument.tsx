import { useState } from 'react';
import {
  isEmergencyTrigger,
  type AlertEvent,
  type HootActions,
  type HootController,
  type HootSnapshot,
  type RelayPeer,
} from '../../contracts';
import { PRESET_COPY, STATUS_COPY, formatTime, getIconForTrigger, triggerLabel } from '../copy';
import { HootIcon } from '../icons/HootIcon';
import { useHootTelemetry } from '../useHoot';
import { SnoozeControl } from './SnoozeControl';

interface ListenInstrumentProps {
  snapshot: HootSnapshot;
  actions: HootActions;
  controller?: HootController;
  onOpenPair?: () => void;
}

function formatPeerNames(peers: readonly RelayPeer[]): string {
  if (peers.length === 0) return 'Paired device';
  if (peers.length === 1) return peers[0].name;
  if (peers.length === 2) return `${peers[0].name} and ${peers[1].name}`;
  return `${peers[0].name} and ${peers.length - 1} others`;
}

const WAVE_BAR_COUNT = 48;
const WAVE_IDLE_WEIGHTS: readonly number[] = [
  0.14, 0.22, 0.34, 0.26, 0.44, 0.62, 0.84, 0.96, 0.78, 0.94, 0.68, 0.56,
  0.64, 0.46, 0.36, 0.58, 0.82, 0.66, 0.42, 0.26, 0.52, 0.76, 0.90, 0.68,
  0.96, 0.84, 0.56, 0.22, 0.14, 0.42, 0.64, 0.48, 0.34, 0.28, 0.56, 0.78,
  0.92, 1.00, 0.74, 0.90, 0.86, 0.62, 0.46, 0.52, 0.36, 0.28, 0.20, 0.12,
];

function resolveWaveHeights(
  waveBands: readonly number[] | undefined,
  levelNormalized: number,
  isOn: boolean,
): number[] {
  if (!isOn) {
    return WAVE_IDLE_WEIGHTS.map((w) => Number((0.08 + w * 0.38).toFixed(3)));
  }
  const baseLevel = Math.min(1, Math.max(0, levelNormalized));
  if (waveBands && waveBands.length >= WAVE_BAR_COUNT) {
    return Array.from({ length: WAVE_BAR_COUNT }, (_, i) => {
      const val = Math.min(1, Math.max(0, waveBands[i] ?? baseLevel));
      return Number(Math.max(0.08, val).toFixed(3));
    });
  }
  const boosted = Math.min(1, Math.pow(baseLevel, 0.62) * 1.15);
  return WAVE_IDLE_WEIGHTS.map((w) =>
    Number(Math.max(0.08, Math.min(1, 0.08 + boosted * w * 0.92)).toFixed(3)),
  );
}

function SoundWaveBars({
  waveBands,
  levelNormalized,
  isOn,
}: {
  waveBands?: readonly number[];
  levelNormalized: number;
  isOn: boolean;
}) {
  const heights = resolveWaveHeights(waveBands, levelNormalized, isOn);
  return (
    <div
      aria-hidden="true"
      className="hoot-wave"
      data-active={isOn ? 'true' : 'false'}
    >
      {heights.map((scale, index) => (
        <span
          key={index}
          className="hoot-wave-bar"
          style={{ transform: `scaleY(${scale})` }}
        />
      ))}
    </div>
  );
}

function LiveMeter({
  controller,
  fallbackLevel,
  fallbackWaveBands,
  isOn,
}: {
  controller?: HootController;
  fallbackLevel: number;
  fallbackWaveBands?: readonly number[];
  isOn: boolean;
}) {
  if (controller) {
    return <LiveMeterConnected controller={controller} isOn={isOn} />;
  }
  return <SoundWaveBars waveBands={fallbackWaveBands} levelNormalized={fallbackLevel} isOn={isOn} />;
}

function LiveMeterConnected({ controller, isOn }: { controller: HootController; isOn: boolean }) {
  const telemetry = useHootTelemetry(controller);
  return (
    <SoundWaveBars
      waveBands={telemetry.waveBands}
      levelNormalized={telemetry.levelNormalized}
      isOn={isOn}
    />
  );
}

export function ListenInstrument({
  snapshot,
  actions,
  controller,
  onOpenPair,
}: ListenInstrumentProps) {
  const [pending, setPending] = useState(false);
  const { status, micError, activeAlerts, activeAlert, telemetry, snooze, relay } = snapshot;
  const isReceiverOnly = relay.role === 'receiver';
  const isRelayConnected = relay.status === 'connected' || relay.status === 'local_only';
  const listeningPeers = relay.peers.filter((p) => p.listening);
  const peerIsListening = listeningPeers.length > 0;
  const isOn = !isReceiverOnly && status !== 'idle' && status !== 'error';
  const busy = pending || status === 'starting';

  const baseCopy = STATUS_COPY[status];
  let heroTitle = baseCopy.title;
  let heroDetail = baseCopy.detail;

  if (isReceiverOnly) {
    if (!isRelayConnected) {
      heroTitle = 'Receiver mode';
      heroDetail = 'Pair with a listening device to receive alerts here.';
    } else if (peerIsListening) {
      const names = formatPeerNames(listeningPeers);
      heroTitle = `${names} ${listeningPeers.length === 1 ? 'is' : 'are'} listening`;
      heroDetail = 'Alerts from your paired device will appear here.';
    } else if (relay.peers.length > 0) {
      heroTitle = 'Ready for alerts';
      heroDetail = `Connected to ${formatPeerNames(relay.peers)} (not listening yet).`;
    } else {
      heroTitle = 'Waiting for listener';
      heroDetail = `${relay.roomCode ? `Room ${relay.roomCode}` : 'Paired room'}: open HuliHoot on your listening device.`;
    }
  } else if (status === 'listening') {
    if (relay.peers.length > 0) {
      if (relay.role === 'listener') {
        heroDetail = `Relaying alerts to ${formatPeerNames(relay.peers)}.`;
      } else if (peerIsListening) {
        heroDetail = `Listening here and on ${formatPeerNames(listeningPeers)}.`;
      } else {
        heroDetail = `Listening here and relaying to ${formatPeerNames(relay.peers)}.`;
      }
    } else if (isRelayConnected && relay.roomCode) {
      heroDetail = `Room ${relay.roomCode} ready. Waiting for paired device.`;
    }
  } else if (status === 'idle') {
    if (peerIsListening) {
      const names = formatPeerNames(listeningPeers);
      heroDetail = `${names} ${listeningPeers.length === 1 ? 'is' : 'are'} listening. Alerts will reach this device.`;
    } else if (relay.peers.length > 0) {
      heroDetail = `Paired with ${formatPeerNames(relay.peers)}. Turn on listening to relay alerts.`;
    }
  }

  const activeProfile =
    snapshot.profiles.find((p) => p.id === snapshot.activeProfileId) ?? snapshot.profiles[0];
  const enabledSoundCount = Object.values(snapshot.enabledTriggers).filter(Boolean).length;
  const presetLabel = PRESET_COPY[snapshot.presetId]?.label ?? 'Quiet';
  const micApiUnavailable =
    typeof window !== 'undefined' &&
    (!window.isSecureContext ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia);

  const stackedAlerts: AlertEvent[] =
    activeAlerts && activeAlerts.length > 0
      ? activeAlerts.slice(0, 5)
      : activeAlert
        ? [activeAlert]
        : [];

  const toggle = async () => {
    if (isReceiverOnly) return;
    if (isOn) {
      actions.disarm();
      return;
    }
    setPending(true);
    try {
      await actions.arm();
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="hoot-panel hoot-listen-hero" aria-labelledby="hoot-listen-title">
      <div className="hoot-panel-body flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="hoot-listen-title" className="m-0 text-[length:var(--text-2xl)] font-semibold leading-tight">
              <span aria-live="polite">{heroTitle}</span>
            </h2>
            <p className="hoot-muted m-0 mt-1.5">{heroDetail}</p>
            <p className="hoot-readiness-strip m-0 mt-2 tabular-nums">
              <span>{activeProfile?.name ?? 'Everyday'}</span>
              <span aria-hidden="true">·</span>
              <span>{enabledSoundCount} {enabledSoundCount === 1 ? 'sound' : 'sounds'} active</span>
              <span aria-hidden="true">·</span>
              <span>{presetLabel} room</span>
            </p>
          </div>
        </div>

        {!isReceiverOnly && micApiUnavailable ? (
          <div role="status" className="hoot-callout hoot-callout-notice">
            <p className="hoot-small font-semibold m-0">Microphone capture requires HTTPS</p>
            <p className="hoot-muted hoot-small m-0 mt-1">
              Open HuliHoot over HTTPS (or localhost) in a modern browser so microphone listening and encrypted pairing
              can run.
            </p>
          </div>
        ) : null}

        {isReceiverOnly ? (
          <SoundWaveBars
            levelNormalized={peerIsListening ? 0.34 : 0}
            isOn={peerIsListening}
          />
        ) : (
          <LiveMeter
            controller={controller}
            fallbackLevel={telemetry.levelNormalized}
            fallbackWaveBands={telemetry.waveBands}
            isOn={isOn}
          />
        )}

        {isReceiverOnly ? (
          <button
            type="button"
            className={`hoot-btn hoot-btn-block ${isRelayConnected ? '' : 'hoot-btn-primary'}`}
            style={{ minHeight: 54, fontSize: 'var(--text-base)' }}
            onClick={() => onOpenPair?.()}
          >
            <HootIcon
              name={isRelayConnected ? 'wifi' : 'link'}
              size={20}
              jiggle
              style={{ color: isRelayConnected ? 'var(--hoot-accent)' : 'currentColor' }}
            />
            {isRelayConnected ? 'Manage paired devices' : 'Pair a device'}
          </button>
        ) : (
          <button
            type="button"
            className={`hoot-btn hoot-btn-block ${isOn ? '' : 'hoot-btn-primary'}`}
            style={{ minHeight: 54, fontSize: 'var(--text-base)' }}
            onClick={toggle}
            disabled={busy}
            aria-pressed={isOn}
          >
            <HootIcon
              name={isOn ? 'micOff' : 'mic'}
              size={20}
              jiggle
              style={{ color: isOn ? 'var(--hoot-accent)' : 'currentColor' }}
            />
            {busy ? 'Starting' : isOn ? 'Stop listening' : 'Start listening'}
          </button>
        )}

        {isOn || snooze.untilMs || (isReceiverOnly && isRelayConnected) ? (
          <SnoozeControl snooze={snooze} actions={actions} />
        ) : null}
      </div>

      {!isReceiverOnly && micError ? (
        <div role="alert" className="hoot-fade-in mt-3 rounded-[var(--radius-inner)] border border-[var(--accent-alarm)] p-3">
          <p className="m-0 flex items-center gap-2 font-semibold">
            <HootIcon name="alertTriangle" size={18} style={{ color: 'var(--accent-alarm)' }} />
            {micError.message}
          </p>
          <p className="hoot-muted hoot-small m-0 mt-1">{micError.recoveryHint}</p>
          <button type="button" className="hoot-btn mt-3" onClick={toggle} disabled={busy}>
            Try again
          </button>
        </div>
      ) : null}

      {stackedAlerts.length > 0 ? (
        <div className="hoot-alert-stack" aria-label="Active alerts">
          {stackedAlerts.length >= 2 ? (
            <div className="hoot-alert-stack-head">
              <span className="hoot-small font-semibold tabular-nums">
                {stackedAlerts.length} active alerts
              </span>
              <button
                type="button"
                className="hoot-btn hoot-btn-compact hoot-btn-quiet"
                onClick={actions.dismissAllAlerts}
              >
                Clear all
              </button>
            </div>
          ) : null}
          {stackedAlerts.map((alert) => (
            <ActiveAlertCard
              key={alert.id}
              alert={alert}
              snapshot={snapshot}
              actions={actions}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ActiveAlertCard({
  alert,
  snapshot,
  actions,
}: {
  alert: AlertEvent;
  snapshot: HootSnapshot;
  actions: HootActions;
}) {
  const emergency = isEmergencyTrigger(alert.triggerId);
  const iconName = getIconForTrigger(alert.triggerId, snapshot.customFingerprints);
  const label = triggerLabel(
    alert.triggerId,
    alert.triggerId.startsWith('custom') ? alert.label : null,
    snapshot.customFingerprints,
  );

  return (
    <div
      role="alert"
      className={`hoot-alert-card hoot-fade-in ${emergency ? 'hoot-alert-card-emergency' : ''}`}
    >
      <div className="flex items-start gap-3 p-1">
        <span className={`hoot-glyph ${emergency ? 'hoot-glyph-emergency' : ''}`}>
          <HootIcon name={iconName} size={22} jiggle />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="m-0 text-[length:var(--text-xl)] font-semibold leading-tight">{label}</p>
            {alert.remote ? (
              <span className="hoot-badge">
                <HootIcon name="wifi" size={13} />
                From {alert.sourceDeviceName || 'Paired device'}
              </span>
            ) : null}
          </div>
          <p className="hoot-muted m-0 mt-1">
            Heard at{' '}
            <time dateTime={new Date(alert.timestampMs).toISOString()}>{formatTime(alert.timestampMs)}</time>
            {alert.simulated ? ' (test)' : ''}
          </p>
        </div>
      </div>
      <div className="hoot-alert-actions">
        <button
          type="button"
          className="hoot-btn hoot-btn-primary"
          onClick={() => actions.dismissAlert(alert.id)}
        >
          Got it
        </button>
        {alert.markedFalseAlarm ? (
          <button
            type="button"
            className="hoot-btn"
            onClick={() => actions.undoFalseAlarm(alert.id)}
          >
            Undo
          </button>
        ) : (
          <button
            type="button"
            className="hoot-btn"
            onClick={() => actions.markFalseAlarm(alert.id)}
          >
            False alarm
          </button>
        )}
      </div>
    </div>
  );
}
