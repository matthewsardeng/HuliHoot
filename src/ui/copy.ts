import { AudioWaveform, BellRing, DoorClosed, Hand, Siren, type LucideIcon } from 'lucide-react';
import type { EnvironmentPresetId, MonitorStatus, TriggerId } from '../contracts';

export const TRIGGER_ORDER: TriggerId[] = ['knock', 'doorbell', 'alarm', 'attention', 'custom'];

export const TRIGGER_COPY: Record<TriggerId, { label: string; detail: string; icon: LucideIcon; accentVar: string }> = {
  knock: {
    label: 'Door knock',
    detail: 'Knocking on a door or a desk',
    icon: DoorClosed,
    accentVar: 'var(--accent-knock)',
  },
  doorbell: {
    label: 'Doorbell or ringing',
    detail: 'Doorbells, chimes and phones ringing',
    icon: BellRing,
    accentVar: 'var(--accent-doorbell)',
  },
  alarm: {
    label: 'Alarm or beeping',
    detail: 'Smoke alarms, timers and appliance beeps',
    icon: Siren,
    accentVar: 'var(--accent-alarm)',
  },
  attention: {
    label: 'Clap or shout',
    detail: 'Someone clapping, whistling or shouting for you',
    icon: Hand,
    accentVar: 'var(--accent-attention)',
  },
  custom: {
    label: 'Your sound',
    detail: 'A sound you taught Hoot',
    icon: AudioWaveform,
    accentVar: 'var(--accent-custom)',
  },
};

export const STATUS_COPY: Record<MonitorStatus, { title: string; detail: string }> = {
  idle: { title: 'Not listening', detail: 'Turn on listening to hear the room for you.' },
  starting: { title: 'Starting', detail: 'Asking for the microphone.' },
  listening: { title: 'Listening', detail: 'You will be told when something happens.' },
  calibrating: { title: 'Learning your room', detail: 'Stay quiet for a moment.' },
  teaching: { title: 'Learning your sound', detail: 'Make the sound now.' },
  recovering: { title: 'Reconnecting', detail: 'The microphone dropped. Trying again.' },
  error: { title: 'Microphone problem', detail: 'Hoot cannot hear the room right now.' },
};

export const PRESET_COPY: Record<EnvironmentPresetId, { label: string; detail: string }> = {
  quiet: { label: 'Quiet', detail: 'Bedroom, study or home office' },
  fan_ac: { label: 'Fan or AC', detail: 'Steady hum from a fan or aircon' },
  noisy_cafe: { label: 'Loud room', detail: 'Chatter, music or street noise' },
};

export function triggerLabel(id: TriggerId, customLabel?: string | null): string {
  if (id === 'custom' && customLabel) return customLabel;
  return TRIGGER_COPY[id].label;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function formatTime(ms: number): string {
  return timeFormat.format(ms);
}
