import type { CustomFingerprint } from './types';

export type SoundCategoryId =
  | 'emergency'
  | 'alarms'
  | 'doors'
  | 'people'
  | 'home_pets'
  | 'library'
  | 'custom';

export type BuiltInTriggerId =
  // emergency (6)
  | 'smoke_fire'
  | 'ambulance'
  | 'police'
  | 'fire_truck'
  | 'siren'
  | 'car_alarm'
  // alarms (4)
  | 'alarm_beep'
  | 'microwave'
  | 'alarm_clock'
  | 'buzzer'
  // doors (4)
  | 'knock'
  | 'doorbell'
  | 'phone_ring'
  | 'door_slam'
  // people (4)
  | 'clap_snap'
  | 'shout'
  | 'whistle'
  | 'baby_cry'
  // home_pets (5)
  | 'dog_bark'
  | 'cat_meow'
  | 'glass_break'
  | 'running_water'
  | 'car_horn';

export type ExtraLibraryTriggerId =
  | 'steam_whistle'
  | 'toilet_flush'
  | 'cough'
  | 'sneeze'
  | 'snoring'
  | 'thunder'
  | 'gunshot'
  | 'fireworks'
  | 'vacuum'
  | 'hair_dryer'
  | 'blender'
  | 'keys_jangling'
  | 'clock_tick'
  | 'bird';

export type CustomTriggerId = `custom:${string}`;
export type TriggerId = string;

export interface SoundCategoryMeta {
  id: SoundCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  priority: number;
  accentHex: string;
  icon: string;
}

export interface TriggerMeta {
  id: TriggerId;
  categoryId: SoundCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  defaultEnabled: boolean;
  baseThreshold: number;
  cooldownMs: number;
  accentHex: string;
  priority?: number;
  yamnetLabels?: readonly string[];
  confirmFrames?: number;
  strongSingle?: number;
  minTonalityDb?: number;
  isEmergency?: boolean;
  isExtraLibrary?: boolean;
}

export interface SoundDefinition extends TriggerMeta {
  id: BuiltInTriggerId | ExtraLibraryTriggerId;
  yamnetLabels: readonly string[];
  priority: number;
}

export const DEFAULT_TRIGGER_COOLDOWN_MS = 3000;

export const SOUND_CATEGORIES: readonly SoundCategoryMeta[] = [
  {
    id: 'emergency',
    label: 'Emergency & Safety',
    shortLabel: 'Emergency',
    description: 'Smoke/fire alarms, emergency vehicle sirens, and urgent safety alerts.',
    priority: 100,
    accentHex: '#B91C1C',
    icon: 'siren',
  },
  {
    id: 'alarms',
    label: 'Alarms & Appliances',
    shortLabel: 'Alarms',
    description: 'Kitchen timers, microwave beeps, alarm clocks, and buzzers.',
    priority: 90,
    accentHex: '#C2410C',
    icon: 'alarm-clock',
  },
  {
    id: 'doors',
    label: 'Doors & Communication',
    shortLabel: 'Doors',
    description: 'Door knocks, doorbells, chimes, phone rings, and door slams.',
    priority: 85,
    accentHex: '#B45309',
    icon: 'door-open',
  },
  {
    id: 'people',
    label: 'People & Attention',
    shortLabel: 'People',
    description: 'Opt-in claps, finger snaps, whistles, shouts, and baby crying.',
    priority: 65,
    accentHex: '#0F766E',
    icon: 'hand',
  },
  {
    id: 'home_pets',
    label: 'Home, Pets & Street',
    shortLabel: 'Home & Pets',
    description: 'Opt-in dog barks, cat meows, glass shatter, running water, and horns.',
    priority: 60,
    accentHex: '#4338CA',
    icon: 'home',
  },
  {
    id: 'library',
    label: 'Extended Sound Library',
    shortLabel: 'Library',
    description: 'Additional verified YAMNet sounds you can opt into.',
    priority: 55,
    accentHex: '#475569',
    icon: 'library',
  },
  {
    id: 'custom',
    label: 'Custom Taught Sounds',
    shortLabel: 'Custom',
    description: 'Your local 2-second learned 32-band spectral fingerprints.',
    priority: 92,
    accentHex: '#0369A1',
    icon: 'sparkles',
  },
] as const;

export const SOUND_CATEGORY_MAP: Record<SoundCategoryId, SoundCategoryMeta> =
  SOUND_CATEGORIES.reduce(
    (acc, cat) => {
      acc[cat.id] = cat;
      return acc;
    },
    {} as Record<SoundCategoryId, SoundCategoryMeta>,
  );

export const SOUND_DEFINITIONS: Record<BuiltInTriggerId, SoundDefinition> = {
  // Emergency (priority 100)
  smoke_fire: {
    id: 'smoke_fire',
    categoryId: 'emergency',
    label: 'Smoke & fire alarm',
    shortLabel: 'Smoke / Fire',
    description: 'High-priority smoke detector and fire alarm tones.',
    yamnetLabels: ['Smoke detector, smoke alarm', 'Fire alarm'],
    defaultEnabled: true,
    baseThreshold: 0.36,
    confirmFrames: 2,
    strongSingle: 0.62,
    minTonalityDb: 8,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 100,
    accentHex: '#B91C1C',
    isEmergency: true,
  },
  ambulance: {
    id: 'ambulance',
    categoryId: 'emergency',
    label: 'Ambulance siren',
    shortLabel: 'Ambulance',
    description: 'Ambulance emergency vehicle siren.',
    yamnetLabels: ['Ambulance (siren)'],
    defaultEnabled: true,
    baseThreshold: 0.34,
    confirmFrames: 2,
    strongSingle: 0.58,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 100,
    accentHex: '#B91C1C',
    isEmergency: true,
  },
  police: {
    id: 'police',
    categoryId: 'emergency',
    label: 'Police siren',
    shortLabel: 'Police',
    description: 'Police car emergency siren.',
    yamnetLabels: ['Police car (siren)'],
    defaultEnabled: true,
    baseThreshold: 0.34,
    confirmFrames: 2,
    strongSingle: 0.58,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 100,
    accentHex: '#B91C1C',
    isEmergency: true,
  },
  fire_truck: {
    id: 'fire_truck',
    categoryId: 'emergency',
    label: 'Fire truck siren',
    shortLabel: 'Fire Truck',
    description: 'Fire engine and fire truck siren.',
    yamnetLabels: ['Fire engine, fire truck (siren)'],
    defaultEnabled: true,
    baseThreshold: 0.34,
    confirmFrames: 2,
    strongSingle: 0.58,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 100,
    accentHex: '#B91C1C',
    isEmergency: true,
  },
  siren: {
    id: 'siren',
    categoryId: 'emergency',
    label: 'Civil / general siren',
    shortLabel: 'Siren',
    description: 'Civil defense and general emergency vehicle sirens.',
    yamnetLabels: ['Siren', 'Civil defense siren', 'Emergency vehicle'],
    defaultEnabled: true,
    baseThreshold: 0.38,
    confirmFrames: 2,
    strongSingle: 0.62,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 99,
    accentHex: '#B91C1C',
    isEmergency: true,
  },
  car_alarm: {
    id: 'car_alarm',
    categoryId: 'emergency',
    label: 'Car alarm',
    shortLabel: 'Car Alarm',
    description: 'Repeating vehicle security alarm.',
    yamnetLabels: ['Car alarm'],
    defaultEnabled: false,
    baseThreshold: 0.42,
    confirmFrames: 2,
    strongSingle: 0.65,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 98,
    accentHex: '#DC2626',
    isEmergency: true,
  },

  // Alarms & Appliances (priority 90-91)
  alarm_beep: {
    id: 'alarm_beep',
    categoryId: 'alarms',
    label: 'Appliance beep / timer',
    shortLabel: 'Timer Beep',
    description: 'Digital appliance beeps, kitchen timers, and dings.',
    yamnetLabels: ['Beep, bleep', 'Ding'],
    defaultEnabled: true,
    baseThreshold: 0.38,
    confirmFrames: 2,
    strongSingle: 0.62,
    minTonalityDb: 8,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 91,
    accentHex: '#C2410C',
  },
  microwave: {
    id: 'microwave',
    categoryId: 'alarms',
    label: 'Microwave',
    shortLabel: 'Microwave',
    description: 'Microwave oven completion tone.',
    yamnetLabels: ['Microwave oven'],
    defaultEnabled: true,
    baseThreshold: 0.40,
    confirmFrames: 2,
    strongSingle: 0.62,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 90,
    accentHex: '#C2410C',
  },
  alarm_clock: {
    id: 'alarm_clock',
    categoryId: 'alarms',
    label: 'Alarm clock',
    shortLabel: 'Alarm Clock',
    description: 'Bedside or digital alarm clock ringing.',
    yamnetLabels: ['Alarm clock'],
    defaultEnabled: true,
    baseThreshold: 0.40,
    confirmFrames: 2,
    strongSingle: 0.62,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 90,
    accentHex: '#C2410C',
  },
  buzzer: {
    id: 'buzzer',
    categoryId: 'alarms',
    label: 'Buzzer',
    shortLabel: 'Buzzer',
    description: 'Intercom, dryer, or game buzzer.',
    yamnetLabels: ['Buzzer'],
    defaultEnabled: true,
    baseThreshold: 0.40,
    confirmFrames: 2,
    strongSingle: 0.62,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 90,
    accentHex: '#C2410C',
  },

  // Doors & Communication (priority 85)
  knock: {
    id: 'knock',
    categoryId: 'doors',
    label: 'Door knock',
    shortLabel: 'Knock',
    description: 'Crisp wooden door knocks with acoustic verification.',
    yamnetLabels: ['Knock'],
    defaultEnabled: true,
    baseThreshold: 0.48,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 85,
    accentHex: '#B45309',
  },
  doorbell: {
    id: 'doorbell',
    categoryId: 'doors',
    label: 'Doorbell & chime',
    shortLabel: 'Doorbell',
    description: 'Doorbells, ding-dong chimes, and entry bells.',
    yamnetLabels: ['Doorbell', 'Ding-dong', 'Chime', 'Bell', 'Wind chime', 'Tubular bells'],
    defaultEnabled: true,
    baseThreshold: 0.40,
    minTonalityDb: 7,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 85,
    accentHex: '#4338CA',
  },
  phone_ring: {
    id: 'phone_ring',
    categoryId: 'doors',
    label: 'Phone ringing',
    shortLabel: 'Phone Ring',
    description: 'Landline telephone bells and mobile ringtones.',
    yamnetLabels: ['Telephone bell ringing', 'Ringtone', 'Telephone'],
    defaultEnabled: true,
    baseThreshold: 0.40,
    minTonalityDb: 7,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 85,
    accentHex: '#4338CA',
  },
  door_slam: {
    id: 'door_slam',
    categoryId: 'doors',
    label: 'Door slam',
    shortLabel: 'Door Slam',
    description: 'Heavy door closing or slam impact.',
    yamnetLabels: ['Slam'],
    defaultEnabled: false,
    baseThreshold: 0.52,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 82,
    accentHex: '#B45309',
  },

  // People & Attention (priority 65, ALL defaultEnabled: false)
  clap_snap: {
    id: 'clap_snap',
    categoryId: 'people',
    label: 'Clap & finger snap',
    shortLabel: 'Clap / Snap',
    description: 'Opt-in hand claps, finger snaps, and applause.',
    yamnetLabels: ['Clapping', 'Finger snapping', 'Applause'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 65,
    accentHex: '#0F766E',
  },
  shout: {
    id: 'shout',
    categoryId: 'people',
    label: 'Shout & scream',
    shortLabel: 'Shout',
    description: 'Opt-in raised voices, calls, and screams.',
    yamnetLabels: ['Shout', 'Yell', 'Screaming', 'Bellow', 'Children shouting'],
    defaultEnabled: false,
    baseThreshold: 0.48,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 65,
    accentHex: '#0F766E',
  },
  whistle: {
    id: 'whistle',
    categoryId: 'people',
    label: 'Whistle',
    shortLabel: 'Whistle',
    description: 'Opt-in human whistling or whistle calls.',
    yamnetLabels: ['Whistle', 'Whistling'],
    defaultEnabled: false,
    baseThreshold: 0.42,
    minTonalityDb: 8,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 65,
    accentHex: '#0F766E',
  },
  baby_cry: {
    id: 'baby_cry',
    categoryId: 'people',
    label: 'Baby & crying',
    shortLabel: 'Baby Cry',
    description: 'Opt-in infant crying and sobbing.',
    yamnetLabels: ['Baby cry, infant cry', 'Crying, sobbing'],
    defaultEnabled: false,
    baseThreshold: 0.42,
    confirmFrames: 2,
    strongSingle: 0.64,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 68,
    accentHex: '#0F766E',
  },

  // Home & Pets (priority 60, ALL defaultEnabled: false)
  dog_bark: {
    id: 'dog_bark',
    categoryId: 'home_pets',
    label: 'Dog bark',
    shortLabel: 'Dog Bark',
    description: 'Opt-in dog barking.',
    yamnetLabels: ['Bark', 'Dog'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 60,
    accentHex: '#4338CA',
  },
  cat_meow: {
    id: 'cat_meow',
    categoryId: 'home_pets',
    label: 'Cat meow',
    shortLabel: 'Cat Meow',
    description: 'Opt-in cat meowing.',
    yamnetLabels: ['Meow', 'Cat'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 60,
    accentHex: '#4338CA',
  },
  glass_break: {
    id: 'glass_break',
    categoryId: 'home_pets',
    label: 'Glass shatter',
    shortLabel: 'Glass Break',
    description: 'Opt-in breaking or shattering glass.',
    yamnetLabels: ['Shatter', 'Glass', 'Smash, crash'],
    defaultEnabled: false,
    baseThreshold: 0.48,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 64,
    accentHex: '#4338CA',
  },
  running_water: {
    id: 'running_water',
    categoryId: 'home_pets',
    label: 'Running water',
    shortLabel: 'Water Tap',
    description: 'Opt-in faucet or sink running water.',
    yamnetLabels: ['Water tap, faucet', 'Sink (filling or washing)'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    confirmFrames: 2,
    strongSingle: 0.68,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 60,
    accentHex: '#4338CA',
  },
  car_horn: {
    id: 'car_horn',
    categoryId: 'home_pets',
    label: 'Car / air horn',
    shortLabel: 'Car Horn',
    description: 'Opt-in vehicle horn or truck air horn.',
    yamnetLabels: ['Vehicle horn, car horn, honking', 'Air horn, truck horn'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 62,
    accentHex: '#4338CA',
  },
};

export const BUILT_IN_TRIGGER_IDS: readonly BuiltInTriggerId[] = Object.keys(
  SOUND_DEFINITIONS,
) as BuiltInTriggerId[];

export const EXTRA_YAMNET_LIBRARY: readonly SoundDefinition[] = [
  {
    id: 'steam_whistle',
    categoryId: 'library',
    label: 'Kettle / steam whistle',
    shortLabel: 'Steam Whistle',
    description: 'Boiling kettle or steam whistle.',
    yamnetLabels: ['Steam whistle'],
    defaultEnabled: false,
    baseThreshold: 0.42,
    minTonalityDb: 8,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'toilet_flush',
    categoryId: 'library',
    label: 'Toilet flush',
    shortLabel: 'Toilet Flush',
    description: 'Bathroom toilet flushing.',
    yamnetLabels: ['Toilet flush'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'cough',
    categoryId: 'library',
    label: 'Cough',
    shortLabel: 'Cough',
    description: 'Human coughing nearby.',
    yamnetLabels: ['Cough'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'sneeze',
    categoryId: 'library',
    label: 'Sneeze',
    shortLabel: 'Sneeze',
    description: 'Human sneezing nearby.',
    yamnetLabels: ['Sneeze'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'snoring',
    categoryId: 'library',
    label: 'Snoring',
    shortLabel: 'Snoring',
    description: 'Steady snoring sounds.',
    yamnetLabels: ['Snoring'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    confirmFrames: 2,
    strongSingle: 0.68,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'thunder',
    categoryId: 'library',
    label: 'Thunderstorm',
    shortLabel: 'Thunder',
    description: 'Thunderclap or rolling thunderstorm.',
    yamnetLabels: ['Thunderstorm', 'Thunder'],
    defaultEnabled: false,
    baseThreshold: 0.44,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'gunshot',
    categoryId: 'library',
    label: 'Gunshot / bang',
    shortLabel: 'Gunshot',
    description: 'Sharp gunshot or loud bang.',
    yamnetLabels: ['Gunshot, gunfire'],
    defaultEnabled: false,
    baseThreshold: 0.48,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 58,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'fireworks',
    categoryId: 'library',
    label: 'Fireworks',
    shortLabel: 'Fireworks',
    description: 'Fireworks or firecracker pops.',
    yamnetLabels: ['Fireworks', 'Firecracker'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'vacuum',
    categoryId: 'library',
    label: 'Vacuum cleaner',
    shortLabel: 'Vacuum',
    description: 'Vacuum cleaner motor running.',
    yamnetLabels: ['Vacuum cleaner'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    confirmFrames: 2,
    strongSingle: 0.68,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'hair_dryer',
    categoryId: 'library',
    label: 'Hair dryer',
    shortLabel: 'Hair Dryer',
    description: 'Hair dryer running nearby.',
    yamnetLabels: ['Hair dryer'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    confirmFrames: 2,
    strongSingle: 0.68,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'blender',
    categoryId: 'library',
    label: 'Blender',
    shortLabel: 'Blender',
    description: 'Kitchen blender running.',
    yamnetLabels: ['Blender'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'keys_jangling',
    categoryId: 'library',
    label: 'Keys jangling',
    shortLabel: 'Keys',
    description: 'Metallic key jangling.',
    yamnetLabels: ['Keys jangling'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'clock_tick',
    categoryId: 'library',
    label: 'Clock ticking',
    shortLabel: 'Clock Tick',
    description: 'Mechanical clock tick-tock.',
    yamnetLabels: ['Clock', 'Tick-tock'],
    defaultEnabled: false,
    baseThreshold: 0.48,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
  {
    id: 'bird',
    categoryId: 'library',
    label: 'Bird / crow',
    shortLabel: 'Bird',
    description: 'Bird chirping or crow cawing.',
    yamnetLabels: ['Bird', 'Crow'],
    defaultEnabled: false,
    baseThreshold: 0.46,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
    isExtraLibrary: true,
  },
] as const;

export const EXTRA_LIBRARY_MAP: Record<ExtraLibraryTriggerId, SoundDefinition> =
  EXTRA_YAMNET_LIBRARY.reduce(
    (acc, def) => {
      acc[def.id as ExtraLibraryTriggerId] = def;
      return acc;
    },
    {} as Record<ExtraLibraryTriggerId, SoundDefinition>,
  );

const CUSTOM_DEFAULT_META: TriggerMeta = {
  id: 'custom',
  categoryId: 'custom',
  label: 'Custom Sound',
  shortLabel: 'Custom',
  description: 'Your local 2-second learned spectral fingerprint (32-band).',
  defaultEnabled: true,
  baseThreshold: 0.86,
  cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
  priority: 92,
  accentHex: '#0369A1',
};

/** Backward-compatible lookup map across built-in sounds, extra library sounds, and custom. */
export const TRIGGER_META: Record<string, TriggerMeta> = {
  ...SOUND_DEFINITIONS,
  ...EXTRA_LIBRARY_MAP,
  custom: CUSTOM_DEFAULT_META,
};

export function isCustomTriggerId(id: TriggerId): id is CustomTriggerId {
  return id === 'custom' || id.startsWith('custom:');
}

export function getCustomFingerprintIdFromTrigger(id: TriggerId): string | null {
  if (id.startsWith('custom:')) {
    return id.slice('custom:'.length);
  }
  return null;
}

export function getTriggerMeta(
  id: TriggerId,
  customFingerprints?: readonly CustomFingerprint[],
): TriggerMeta {
  if (id in SOUND_DEFINITIONS) {
    return SOUND_DEFINITIONS[id as BuiltInTriggerId];
  }
  if (id in EXTRA_LIBRARY_MAP) {
    return EXTRA_LIBRARY_MAP[id as ExtraLibraryTriggerId];
  }
  if (id.startsWith('custom:')) {
    const fpId = id.slice('custom:'.length);
    const fp = customFingerprints?.find((f) => f.id === fpId);
    return {
      ...CUSTOM_DEFAULT_META,
      id,
      label: fp?.label ?? 'Custom Sound',
      shortLabel: fp?.label ?? 'Custom',
    };
  }
  if (id === 'custom') {
    return CUSTOM_DEFAULT_META;
  }
  return {
    id,
    categoryId: 'library',
    label: id,
    shortLabel: id,
    description: 'Custom or extended sound trigger.',
    defaultEnabled: false,
    baseThreshold: 0.45,
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    priority: 55,
    accentHex: '#475569',
  };
}

export function getCategoryForTrigger(id: TriggerId): SoundCategoryId {
  if (id in SOUND_DEFINITIONS) {
    return SOUND_DEFINITIONS[id as BuiltInTriggerId].categoryId;
  }
  if (id in EXTRA_LIBRARY_MAP) {
    return 'library';
  }
  if (isCustomTriggerId(id)) {
    return 'custom';
  }
  return 'library';
}

export function isEmergencyTrigger(id: TriggerId): boolean {
  if (id in SOUND_DEFINITIONS) {
    return Boolean(SOUND_DEFINITIONS[id as BuiltInTriggerId].isEmergency);
  }
  return false;
}

export function getTriggersForCategory(categoryId: SoundCategoryId): SoundDefinition[] {
  if (categoryId === 'library') {
    return [...EXTRA_YAMNET_LIBRARY];
  }
  return BUILT_IN_TRIGGER_IDS.map((id) => SOUND_DEFINITIONS[id]).filter(
    (def) => def.categoryId === categoryId,
  );
}

export function createDefaultEnabledTriggers(): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const id of BUILT_IN_TRIGGER_IDS) {
    map[id] = SOUND_DEFINITIONS[id].defaultEnabled;
  }
  map.custom = true;
  return map;
}

export function createDefaultSensitivityOffsets(): Record<string, number> {
  const map: Record<string, number> = {};
  for (const id of BUILT_IN_TRIGGER_IDS) {
    map[id] = 0;
  }
  map.custom = 0;
  return map;
}

const LEGACY_TRIGGER_EXPANSION: Record<string, readonly BuiltInTriggerId[]> = {
  alarm: [
    'smoke_fire',
    'ambulance',
    'police',
    'fire_truck',
    'siren',
    'alarm_beep',
    'microwave',
    'alarm_clock',
    'buzzer',
  ],
  doorbell: ['doorbell', 'phone_ring'],
  knock: ['knock'],
  attention: ['clap_snap', 'whistle', 'shout'],
};

/**
 * Migrates a legacy v1 enabledTriggers map (`knock`, `doorbell`, `alarm`, `attention`, `custom`)
 * into the v2 granular 23-sound map, preserving any v2 keys already present.
 */
export function migrateLegacyTriggerMap(
  old: Record<string, boolean> | null | undefined,
): Record<string, boolean> {
  const result = createDefaultEnabledTriggers();
  if (!old || typeof old !== 'object') {
    return result;
  }

  // First apply legacy group expansions if v2 keys aren't explicitly set
  for (const [legacyKey, targets] of Object.entries(LEGACY_TRIGGER_EXPANSION)) {
    if (typeof old[legacyKey] === 'boolean') {
      for (const targetId of targets) {
        if (typeof old[targetId] !== 'boolean') {
          result[targetId] = old[legacyKey];
        }
      }
    }
  }

  // Then overlay any v2 keys, extra library keys, or custom keys directly
  for (const [key, value] of Object.entries(old)) {
    if (typeof value !== 'boolean') continue;
    if (key === 'alarm' || key === 'attention') continue;
    result[key] = value;
  }

  return result;
}

/**
 * Migrates a legacy v1 sensitivityOffsets map into the v2 granular map,
 * preserving any v2 keys already present.
 */
export function migrateLegacyOffsetMap(
  old: Record<string, number> | null | undefined,
): Record<string, number> {
  const result = createDefaultSensitivityOffsets();
  if (!old || typeof old !== 'object') {
    return result;
  }

  for (const [legacyKey, targets] of Object.entries(LEGACY_TRIGGER_EXPANSION)) {
    const val = old[legacyKey];
    if (typeof val === 'number' && Number.isFinite(val)) {
      for (const targetId of targets) {
        if (typeof old[targetId] !== 'number') {
          result[targetId] = val;
        }
      }
    }
  }

  for (const [key, value] of Object.entries(old)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (key === 'alarm' || key === 'attention') continue;
    result[key] = value;
  }

  return result;
}
