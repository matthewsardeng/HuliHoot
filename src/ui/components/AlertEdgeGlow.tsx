import type { CSSProperties } from 'react';
import type { AlertEvent } from '../../contracts';
import '../../styles/standby.css';
import { TRIGGER_COPY } from '../copy';

interface AlertEdgeGlowProps {
  alert: AlertEvent | null;
}

export function AlertEdgeGlow({ alert }: AlertEdgeGlowProps) {
  if (!alert) return null;
  const style = { '--edge-glow-accent': TRIGGER_COPY[alert.triggerId].accentVar } as CSSProperties;
  return <div key={alert.id} className="hoot-edge-glow" aria-hidden="true" style={style} />;
}
