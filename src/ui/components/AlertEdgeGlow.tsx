import type { CSSProperties } from 'react';
import {
  isEmergencyTrigger,
  type AlertEvent,
  type VisualFlashMode,
} from '../../contracts';
import '../../styles/standby.css';

interface AlertEdgeGlowProps {
  alert: AlertEvent | null;
  mode?: VisualFlashMode;
}

export function AlertEdgeGlow({ alert, mode = 'edge_glow' }: AlertEdgeGlowProps) {
  if (!alert || mode === 'off') return null;
  const emergency = isEmergencyTrigger(alert.triggerId);
  const accent = emergency ? 'var(--accent-alarm)' : 'var(--hoot-accent)';
  const style = { '--edge-glow-accent': accent } as CSSProperties;
  const className = mode === 'full_flash' ? 'hoot-full-flash' : 'hoot-edge-glow';
  return <div key={alert.id} className={className} aria-hidden="true" style={style} />;
}
