import type { HootActions, HootController, TelemetrySnapshot } from '../../contracts';
import { HootIcon } from '../icons/HootIcon';
import { useHootTelemetry } from '../useHoot';

interface LiveHearingPillProps {
  controller?: HootController;
  telemetry?: TelemetrySnapshot;
  isListening: boolean;
  actions: HootActions;
}

export function LiveHearingPill({
  controller,
  telemetry: directTelemetry,
  isListening,
  actions,
}: LiveHearingPillProps) {
  if (!isListening) return null;
  if (controller) {
    return <LiveHearingPillConnected controller={controller} actions={actions} />;
  }
  return <LiveHearingPillView telemetry={directTelemetry} actions={actions} />;
}

function LiveHearingPillConnected({
  controller,
  actions,
}: {
  controller: HootController;
  actions: HootActions;
}) {
  const telemetry = useHootTelemetry(controller);
  return <LiveHearingPillView telemetry={telemetry} actions={actions} />;
}

function LiveHearingPillView({
  telemetry,
  actions,
}: {
  telemetry?: TelemetrySnapshot;
  actions: HootActions;
}) {
  const top = telemetry?.topCategories?.[0];
  const label = top && top.score >= 0.12 ? top.categoryName : null;

  return (
    <div className="hoot-live-pill" aria-live="off">
      <HootIcon name="waveform" size={18} style={{ color: 'var(--hoot-accent)' }} />
      <span className="hoot-live-pill-text">
        {label ? (
          <>
            Hearing: <strong>{label}</strong>
          </>
        ) : (
          <span className="hoot-muted">Room is quiet</span>
        )}
      </span>
      {label ? (
        <button
          type="button"
          className="hoot-btn hoot-btn-compact hoot-btn-quiet"
          style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
          onClick={() => actions.addIgnoredYamnetClass(label)}
          title={`Ignore "${label}" in this room`}
        >
          <HootIcon name="eyeOff" size={15} />
          Ignore
        </button>
      ) : null}
    </div>
  );
}
