import {
  getTriggerMeta,
  type AccentColorId,
  type AutoDismissSec,
  type ChimeStyle,
  type CustomFingerprint,
  type EnvironmentPresetId,
  type HistoryLimit,
  type MonitorStatus,
  type SoundCategoryId,
  type TriggerId,
  type VibratePattern,
} from '../contracts';
import type { HootIconName } from './icons/HootIcon';

export const CATEGORY_ICON: Record<SoundCategoryId, HootIconName> = {
  emergency: 'siren',
  alarms: 'alarm',
  doors: 'door',
  people: 'hand',
  home_pets: 'home',
  library: 'layers',
  custom: 'spark',
};

export const TRIGGER_ICON: Record<string, HootIconName> = {
  emergency_siren: 'siren',
  smoke_fire: 'fire',
  ambulance: 'ambulance',
  police: 'shieldAlert',
  fire_truck: 'siren',
  siren: 'siren',
  car_alarm: 'car',
  // alarms
  alarm_beep: 'alarm',
  microwave: 'clock',
  alarm_clock: 'clock',
  buzzer: 'bell',
  // doors
  knock: 'door',
  doorbell: 'bell',
  phone_ring: 'phone',
  door_slam: 'door',
  // people
  clap_snap: 'hand',
  shout: 'megaphone',
  whistle: 'musicNote',
  baby_cry: 'baby',
  // home_pets
  dog_bark: 'paw',
  cat_meow: 'cat',
  glass_break: 'glass',
  running_water: 'water',
  car_horn: 'car',
  // extra library
  steam_whistle: 'musicNote',
  toilet_flush: 'water',
  cough: 'megaphone',
  sneeze: 'megaphone',
  snoring: 'bed',
  thunder: 'flash',
  gunshot: 'alertTriangle',
  fireworks: 'spark',
  vacuum: 'waveform',
  hair_dryer: 'waveform',
  blender: 'waveform',
  keys_jangling: 'bell',
  clock_tick: 'clock',
  bird: 'musicNote',
  // custom fallback
  custom: 'spark',
};

export const CUSTOM_ICON_CHOICES: readonly { name: HootIconName; label: string }[] = [
  { name: 'spark', label: 'Spark' },
  { name: 'bell', label: 'Bell' },
  { name: 'door', label: 'Door' },
  { name: 'alarm', label: 'Timer' },
  { name: 'phone', label: 'Phone' },
  { name: 'paw', label: 'Pet' },
  { name: 'baby', label: 'Baby' },
  { name: 'water', label: 'Water' },
  { name: 'musicNote', label: 'Tone' },
  { name: 'waveform', label: 'Sound' },
];

export const PROFILE_ICON_MAP: Record<string, HootIconName> = {
  sun: 'sun',
  headphones: 'headphones',
  moon: 'moon',
  target: 'briefcase',
  briefcase: 'briefcase',
  bed: 'bed',
  home: 'home',
  spark: 'spark',
};

export function getIconForProfile(icon?: string): HootIconName {
  if (!icon) return 'spark';
  return PROFILE_ICON_MAP[icon] ?? 'spark';
}

export function getIconForCategory(categoryId: SoundCategoryId): HootIconName {
  return CATEGORY_ICON[categoryId] ?? 'waveform';
}

export function getIconForTrigger(
  triggerId: TriggerId,
  customFingerprints?: readonly CustomFingerprint[],
): HootIconName {
  if (triggerId.startsWith('custom:')) {
    const fpId = triggerId.slice('custom:'.length);
    const fp = customFingerprints?.find((item) => item.id === fpId);
    if (fp?.icon && CUSTOM_ICON_CHOICES.some((c) => c.name === fp.icon)) {
      return fp.icon as HootIconName;
    }
    return 'spark';
  }
  return TRIGGER_ICON[triggerId] ?? 'waveform';
}

export const STATUS_COPY: Record<MonitorStatus, { title: string; detail: string }> = {
  idle: { title: 'Not listening', detail: 'Turn on listening to hear the room for you.' },
  starting: { title: 'Starting', detail: 'Asking for the microphone.' },
  listening: { title: 'Listening', detail: 'You will be told when something happens.' },
  calibrating: { title: 'Learning your room', detail: 'Stay quiet for a moment.' },
  teaching: { title: 'Learning your sound', detail: 'Make the sound now.' },
  recovering: { title: 'Reconnecting', detail: 'The microphone dropped. Trying again.' },
  error: { title: 'Microphone problem', detail: 'HuliHoot cannot hear the room right now.' },
};

export const PRESET_COPY: Record<EnvironmentPresetId, { label: string; detail: string }> = {
  quiet: { label: 'Quiet', detail: 'Bedroom, study or home office' },
  fan_ac: { label: 'Fan or AC', detail: 'Steady hum from a fan or aircon' },
  noisy_cafe: { label: 'Loud room', detail: 'Chatter, music or street noise' },
};

export const ACCENT_OPTIONS: readonly {
  id: AccentColorId;
  label: string;
  swatchLight: string;
  swatchDark: string;
}[] = [
  { id: 'amber', label: 'Owl Amber', swatchLight: '#b45309', swatchDark: '#f59e0b' },
  { id: 'indigo', label: 'Soft Indigo', swatchLight: '#4338ca', swatchDark: '#818cf8' },
  { id: 'sage', label: 'Calm Sage', swatchLight: '#0f766e', swatchDark: '#2dd4bf' },
  { id: 'coral', label: 'Warm Coral', swatchLight: '#c2410c', swatchDark: '#fb923c' },
  { id: 'ink', label: 'Ink', swatchLight: '#161616', swatchDark: '#ededea' },
];

export const CHIME_STYLES: readonly { id: ChimeStyle; label: string }[] = [
  { id: 'gentle', label: 'Gentle' },
  { id: 'crisp', label: 'Crisp' },
  { id: 'bell', label: 'Bell' },
  { id: 'urgent', label: 'Urgent' },
  { id: 'pulse', label: 'Pulse' },
];

export const VIBRATE_PATTERNS: readonly { id: VibratePattern; label: string }[] = [
  { id: 'short', label: 'Short' },
  { id: 'double', label: 'Double' },
  { id: 'urgent', label: 'Urgent' },
  { id: 'long', label: 'Long' },
];

export const AUTO_DISMISS_OPTIONS: readonly { value: AutoDismissSec; label: string }[] = [
  { value: 0, label: 'Manual' },
  { value: 5, label: '5s' },
  { value: 10, label: '10s' },
  { value: 20, label: '20s' },
  { value: 30, label: '30s' },
];

export const HISTORY_LIMIT_OPTIONS: readonly HistoryLimit[] = [50, 200, 500];

export function triggerLabel(
  id: TriggerId,
  customLabel?: string | null,
  customFingerprints?: readonly CustomFingerprint[],
): string {
  if (customLabel && (id === 'custom' || id.startsWith('custom:'))) {
    return customLabel;
  }
  return getTriggerMeta(id, customFingerprints).label;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function formatTime(ms: number): string {
  return timeFormat.format(ms);
}
