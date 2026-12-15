import type { SupabaseClient } from '@supabase/supabase-js';
import type { AlertEvent } from '../audio/types';
import {
  DEFAULT_RELAY_STATE,
  type DeviceRole,
  type RelayMode,
  type RelayPeer,
  type RelayState,
  type RelayStatus,
} from '../contracts/hootContract';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const E2E_SALT_PREFIX = 'hoot-relay-e2e-v2:';
const PBKDF2_ITERATIONS = 100_000;
const MAX_SEEN_ALERT_IDS = 128;

export interface EncryptedRelayPacket {
  v: 1;
  alg: 'aes-gcm' | 'fallback';
  iv: string;
  ct: string;
}

export interface RelayWireAlertMessage {
  kind: 'alert';
  senderId: string;
  sourceDeviceName: string;
  sentAtMs: number;
  alert: {
    id: string;
    triggerId: string;
    categoryId?: AlertEvent['categoryId'];
    label: string;
    timestampMs: number;
    confidence: number;
    snrDb: number;
    latencyMs: number;
    matchedLabel: string;
    explanation: string;
    simulated?: boolean;
  };
}

export type RelayWireDismissMessage =
  | {
      kind: 'dismiss';
      senderId: string;
      sentAtMs: number;
      scope: 'single';
      alertId: string;
    }
  | {
      kind: 'dismiss';
      senderId: string;
      sentAtMs: number;
      scope: 'all';
    };

export type RelayWireMessage = RelayWireAlertMessage | RelayWireDismissMessage;

export type RelayDismissEvent =
  | { scope: 'single'; alertId: string }
  | { scope: 'all' };

export interface RelayTransportHandlers {
  onBroadcast: (packet: EncryptedRelayPacket) => void;
  onPeersChange: (peers: RelayPeer[]) => void;
  onStatusChange: (status: RelayStatus, errorMessage?: string | null) => void;
}

export interface RelayTransport {
  readonly kind: 'supabase' | 'local' | 'custom';
  connect(
    channelName: string,
    selfPeer: RelayPeer,
    handlers: RelayTransportHandlers,
  ): Promise<RelayStatus>;
  send(packet: EncryptedRelayPacket): Promise<void>;
  updatePresence(selfPeer: RelayPeer): Promise<void>;
  disconnect(): Promise<void>;
}

export interface DeviceRelayOptions {
  deviceId?: string;
  initialRole?: DeviceRole;
  initialDeviceName?: string;
  initialMuteLocalWhileRelaying?: boolean;
  initialAutoPairEnabled?: boolean;
  getSupabaseClient?: () => SupabaseClient | null;
  transportFactory?: (channelName: string) => RelayTransport;
  forceFallbackCrypto?: boolean;
  onStateChange?: (state: RelayState) => void;
  onRemoteAlert?: (alert: AlertEvent) => void;
  onRemoteDismiss?: (event: RelayDismissEvent) => void;
}

export function generateRelayRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeRoomCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== ROOM_CODE_LENGTH) return null;
  return cleaned;
}

/**
 * Extracts a 6-character HuliHoot room code from a scanned QR code payload
 * (either a pairing URL with `?pair=XXXXXX` or a bare 6-character room code).
 */
export function extractPairCodeFromQrPayload(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/pair=/i.test(trimmed)) {
    try {
      const url = trimmed.startsWith('?')
        ? new URL(`https://hulihoot.local/${trimmed}`)
        : /^https?:\/\//i.test(trimmed)
          ? new URL(trimmed)
          : new URL(`https://${trimmed}`);
      let param: string | null = null;
      for (const [k, v] of url.searchParams.entries()) {
        if (k.toLowerCase() === 'pair') {
          param = v;
          break;
        }
      }
      if (!param && url.hash) {
        const hashMatch = /(?:^|[#&?])pair=([^&#\s]+)/i.exec(url.hash);
        if (hashMatch) {
          param = decodeURIComponent(hashMatch[1]);
        }
      }
      const code = normalizeRoomCode(param);
      if (code) return code;
    } catch {
      const match = /(?:^|[?&#])pair=([^&#\s]+)/i.exec(trimmed);
      if (match) {
        const code = normalizeRoomCode(decodeURIComponent(match[1]));
        if (code) return code;
      }
    }
    return null;
  }

  // Reject arbitrary URLs/paths that do not carry a `?pair=` parameter
  if (/[/:?#]/.test(trimmed)) return null;
  return normalizeRoomCode(trimmed);
}

function createPeerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `peer-${crypto.randomUUID()}`;
  }
  return `peer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function hasWebCryptoSubtle(): boolean {
  return (
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle !== 'undefined' &&
    typeof crypto.subtle.importKey === 'function' &&
    typeof crypto.subtle.deriveKey === 'function' &&
    typeof crypto.subtle.encrypt === 'function' &&
    typeof crypto.subtle.decrypt === 'function'
  );
}

function fnv1a32(data: Uint8Array, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    hash ^= data[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function fallbackKeystream(secret: string, ivBytes: Uint8Array, length: number): Uint8Array {
  const encoder = new TextEncoder();
  const secretBytes = encoder.encode(`${E2E_SALT_PREFIX}${secret}`);
  const out = new Uint8Array(length);
  let state = fnv1a32(secretBytes, 0x811c9dc5);
  state = fnv1a32(ivBytes, state);
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state ^ (i & 0xff), 0x01000193) + 0x9e3779b9) >>> 0;
    out[i] = (state >>> 24) ^ (state & 0xff);
  }
  return out;
}

function fallbackMacTag(secret: string, ivBytes: Uint8Array, cipherBytes: Uint8Array): Uint8Array {
  const encoder = new TextEncoder();
  const secretBytes = encoder.encode(`${E2E_SALT_PREFIX}mac:${secret}`);
  const h1 = fnv1a32(cipherBytes, fnv1a32(ivBytes, fnv1a32(secretBytes, 0x811c9dc5)));
  const h2 = fnv1a32(ivBytes, fnv1a32(cipherBytes, fnv1a32(secretBytes, 0x9e3779b9)));
  const tag = new Uint8Array(8);
  tag[0] = (h1 >>> 24) & 0xff;
  tag[1] = (h1 >>> 16) & 0xff;
  tag[2] = (h1 >>> 8) & 0xff;
  tag[3] = h1 & 0xff;
  tag[4] = (h2 >>> 24) & 0xff;
  tag[5] = (h2 >>> 16) & 0xff;
  tag[6] = (h2 >>> 8) & 0xff;
  tag[7] = h2 & 0xff;
  return tag;
}

async function deriveAesGcmKey(secret: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode(E2E_SALT_PREFIX),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts a metadata-only relay message client-side using Web Crypto
 * PBKDF2-SHA256 + AES-GCM-256 (with a deterministic keyed fallback when
 * crypto.subtle is unavailable in an insecure HTTP context).
 */
export async function encryptRelayPayload(
  payload: RelayWireMessage,
  secret: string,
  options?: { forceFallback?: boolean },
): Promise<EncryptedRelayPacket> {
  const encoder = new TextEncoder();
  const plaintext = encoder.encode(JSON.stringify(payload));
  const iv = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(iv);
  } else {
    for (let i = 0; i < iv.length; i += 1) {
      iv[i] = Math.floor(Math.random() * 256);
    }
  }

  if (!options?.forceFallback && hasWebCryptoSubtle()) {
    const key = await deriveAesGcmKey(secret);
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      plaintext,
    );
    return {
      v: 1,
      alg: 'aes-gcm',
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(cipherBuf)),
    };
  }

  const stream = fallbackKeystream(secret, iv, plaintext.length);
  const cipher = new Uint8Array(plaintext.length);
  for (let i = 0; i < plaintext.length; i += 1) {
    cipher[i] = plaintext[i] ^ stream[i];
  }
  const tag = fallbackMacTag(secret, iv, cipher);
  const combined = new Uint8Array(cipher.length + tag.length);
  combined.set(cipher, 0);
  combined.set(tag, cipher.length);

  return {
    v: 1,
    alg: 'fallback',
    iv: bytesToBase64(iv),
    ct: bytesToBase64(combined),
  };
}

/**
 * Decrypts and authenticates an encrypted relay packet. Returns null on wrong
 * key/code, corrupted ciphertext, or invalid schema.
 */
export async function decryptRelayPayload(
  packet: EncryptedRelayPacket,
  secret: string,
): Promise<RelayWireMessage | null> {
  if (!packet || packet.v !== 1 || typeof packet.iv !== 'string' || typeof packet.ct !== 'string') {
    return null;
  }

  try {
    const iv = base64ToBytes(packet.iv);
    const ct = base64ToBytes(packet.ct);
    const decoder = new TextDecoder();
    let jsonText: string;

    if (packet.alg === 'aes-gcm') {
      if (!hasWebCryptoSubtle()) return null;
      const key = await deriveAesGcmKey(secret);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(iv) },
        key,
        new Uint8Array(ct),
      );
      jsonText = decoder.decode(plainBuf);
    } else if (packet.alg === 'fallback') {
      if (ct.length < 8) return null;
      const cipher = ct.subarray(0, ct.length - 8);
      const receivedTag = ct.subarray(ct.length - 8);
      const expectedTag = fallbackMacTag(secret, iv, cipher);
      let diff = 0;
      for (let i = 0; i < 8; i += 1) {
        diff |= receivedTag[i] ^ expectedTag[i];
      }
      if (diff !== 0) return null;
      const stream = fallbackKeystream(secret, iv, cipher.length);
      const plain = new Uint8Array(cipher.length);
      for (let i = 0; i < cipher.length; i += 1) {
        plain[i] = cipher[i] ^ stream[i];
      }
      jsonText = decoder.decode(plain);
    } else {
      return null;
    }

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.senderId !== 'string' || !parsed.senderId) {
      return null;
    }

    if (parsed.kind === 'alert') {
      const alert = parsed.alert as Record<string, unknown> | undefined;
      if (
        !alert ||
        typeof alert !== 'object' ||
        typeof alert.id !== 'string' ||
        typeof alert.triggerId !== 'string' ||
        typeof alert.label !== 'string'
      ) {
        return null;
      }
      return parsed as unknown as RelayWireAlertMessage;
    }

    if (parsed.kind === 'dismiss') {
      if (parsed.scope === 'all') {
        return {
          kind: 'dismiss',
          senderId: parsed.senderId,
          sentAtMs: typeof parsed.sentAtMs === 'number' ? parsed.sentAtMs : Date.now(),
          scope: 'all',
        };
      }
      if (parsed.scope === 'single' && typeof parsed.alertId === 'string' && parsed.alertId.length > 0) {
        return {
          kind: 'dismiss',
          senderId: parsed.senderId,
          sentAtMs: typeof parsed.sentAtMs === 'number' ? parsed.sentAtMs : Date.now(),
          scope: 'single',
          alertId: parsed.alertId,
        };
      }
      return null;
    }

    return null;
  } catch {
    return null;
  }
}

interface LocalBcEnvelope {
  channel: string;
  type: 'broadcast' | 'presence_ping' | 'presence_pong' | 'presence_leave';
  packet?: EncryptedRelayPacket;
  peer?: RelayPeer;
  peerId?: string;
}

/**
 * Local BroadcastChannel('hoot-relay') fallback transport for Guest Mode,
 * offline usage, and same-browser multi-tab testing.
 */
export function createBroadcastChannelRelayTransport(): RelayTransport {
  let bc: BroadcastChannel | null = null;
  let activeChannel = '';
  let currentSelf: RelayPeer | null = null;
  let activeHandlers: RelayTransportHandlers | null = null;
  const peersMap = new Map<string, RelayPeer>();

  const emitPeers = () => {
    activeHandlers?.onPeersChange(Array.from(peersMap.values()));
  };

  return {
    kind: 'local',

    async connect(channelName, selfPeer, handlers): Promise<RelayStatus> {
      activeChannel = channelName;
      currentSelf = selfPeer;
      activeHandlers = handlers;
      peersMap.clear();

      if (typeof BroadcastChannel === 'undefined') {
        handlers.onStatusChange('local_only', null);
        return 'local_only';
      }

      bc = new BroadcastChannel('hoot-relay');
      bc.onmessage = (event: MessageEvent<LocalBcEnvelope>) => {
        const msg = event.data;
        if (!msg || msg.channel !== activeChannel) return;

        if (msg.type === 'broadcast' && msg.packet) {
          handlers.onBroadcast(msg.packet);
          return;
        }
        if (msg.type === 'presence_ping' && msg.peer && msg.peer.id !== currentSelf?.id) {
          peersMap.set(msg.peer.id, msg.peer);
          emitPeers();
          if (currentSelf && bc) {
            bc.postMessage({
              channel: activeChannel,
              type: 'presence_pong',
              peer: { ...currentSelf, lastSeenMs: Date.now() },
            } satisfies LocalBcEnvelope);
          }
          return;
        }
        if (msg.type === 'presence_pong' && msg.peer && msg.peer.id !== currentSelf?.id) {
          peersMap.set(msg.peer.id, msg.peer);
          emitPeers();
          return;
        }
        if (msg.type === 'presence_leave' && msg.peerId) {
          if (peersMap.delete(msg.peerId)) {
            emitPeers();
          }
        }
      };

      bc.postMessage({
        channel: activeChannel,
        type: 'presence_ping',
        peer: selfPeer,
      } satisfies LocalBcEnvelope);

      handlers.onStatusChange('local_only', null);
      return 'local_only';
    },

    async send(packet): Promise<void> {
      if (!bc) return;
      bc.postMessage({
        channel: activeChannel,
        type: 'broadcast',
        packet,
      } satisfies LocalBcEnvelope);
    },

    async updatePresence(selfPeer): Promise<void> {
      currentSelf = selfPeer;
      if (!bc) return;
      bc.postMessage({
        channel: activeChannel,
        type: 'presence_ping',
        peer: selfPeer,
      } satisfies LocalBcEnvelope);
    },

    async disconnect(): Promise<void> {
      if (bc && currentSelf) {
        try {
          bc.postMessage({
            channel: activeChannel,
            type: 'presence_leave',
            peerId: currentSelf.id,
          } satisfies LocalBcEnvelope);
        } catch {
          // Ignore close race
        }
      }
      if (bc) {
        bc.onmessage = null;
        bc.close();
        bc = null;
      }
      peersMap.clear();
      activeHandlers = null;
    },
  };
}

const CONNECT_TIMEOUT_MS = 10_000;

/**
 * Supabase Realtime Broadcast + Presence transport (ephemeral, zero database writes).
 */
export function createSupabaseRelayTransport(
  client: SupabaseClient,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
): RelayTransport {
  let channel: ReturnType<SupabaseClient['channel']> | null = null;
  let selfId = '';
  let latestSelfPeer: RelayPeer | null = null;
  let subscribed = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let retryTrackId: ReturnType<typeof setTimeout> | null = null;
  let visibilityHandler: (() => void) | null = null;

  const clearTimers = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (retryTrackId !== null) {
      clearTimeout(retryTrackId);
      retryTrackId = null;
    }
  };

  const unbindVisibility = () => {
    if (visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
  };

  return {
    kind: 'supabase',

    async connect(channelName, selfPeer, handlers): Promise<RelayStatus> {
      selfId = selfPeer.id;
      latestSelfPeer = { ...selfPeer };
      subscribed = false;

      const ch = client.channel(channelName, {
        config: {
          broadcast: { self: false },
          presence: { key: selfPeer.id, enabled: true },
        },
      });
      channel = ch;

      const syncPeers = () => {
        if (channel !== ch) return;
        const rawState = ch.presenceState() as Record<string, Array<Partial<RelayPeer>>>;
        const byId = new Map<string, RelayPeer>();
        for (const entries of Object.values(rawState)) {
          if (!Array.isArray(entries)) continue;
          for (const entry of entries) {
            if (!entry || typeof entry.id !== 'string' || entry.id === selfId) continue;
            const lastSeenMs =
              typeof entry.lastSeenMs === 'number' && Number.isFinite(entry.lastSeenMs)
                ? entry.lastSeenMs
                : Date.now();
            const existing = byId.get(entry.id);
            if (existing && existing.lastSeenMs > lastSeenMs) continue;
            byId.set(entry.id, {
              id: entry.id,
              name: typeof entry.name === 'string' ? entry.name : 'Paired Device',
              role:
                entry.role === 'listener' || entry.role === 'receiver' || entry.role === 'both'
                  ? entry.role
                  : 'both',
              listening: Boolean(entry.listening),
              lastSeenMs,
            });
          }
        }
        handlers.onPeersChange(Array.from(byId.values()));
      };

      const trackSelf = async (allowRetry = true): Promise<void> => {
        if (channel !== ch || !subscribed || !latestSelfPeer) return;
        const payload: RelayPeer = { ...latestSelfPeer, lastSeenMs: Date.now() };
        try {
          const res = await ch.track(payload);
          syncPeers();
          if (allowRetry && res && res !== 'ok') {
            if (retryTrackId !== null) clearTimeout(retryTrackId);
            retryTrackId = setTimeout(() => {
              retryTrackId = null;
              void trackSelf(false);
            }, 800);
          }
        } catch {
          if (allowRetry) {
            if (retryTrackId !== null) clearTimeout(retryTrackId);
            retryTrackId = setTimeout(() => {
              retryTrackId = null;
              void trackSelf(false);
            }, 800);
          }
        }
      };

      ch.on('broadcast', { event: 'hoot_alert' }, (msg) => {
        if (channel !== ch) return;
        const packet = (msg as { payload?: EncryptedRelayPacket } | null | undefined)?.payload;
        if (packet) {
          handlers.onBroadcast(packet);
        }
      });

      ch.on('presence', { event: 'sync' }, syncPeers);
      ch.on('presence', { event: 'join' }, syncPeers);
      ch.on('presence', { event: 'leave' }, syncPeers);

      if (typeof document !== 'undefined') {
        unbindVisibility();
        visibilityHandler = () => {
          if (document.visibilityState === 'visible' && channel === ch && subscribed) {
            void trackSelf(false);
          }
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }

      return new Promise<RelayStatus>((resolve) => {
        let settled = false;
        const finish = (status: RelayStatus, errorMessage: string | null = null) => {
          if (timeoutId !== null) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          handlers.onStatusChange(status, errorMessage);
          if (!settled) {
            settled = true;
            resolve(status);
          }
        };

        clearTimers();
        timeoutId = setTimeout(() => {
          finish('error', 'Connection timed out. Check your internet and try again.');
        }, connectTimeoutMs);

        ch.subscribe((status: string) => {
          if (channel !== ch) return;
          if (status === 'SUBSCRIBED') {
            subscribed = true;
            finish('connected', null);
            void trackSelf(true);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            subscribed = false;
            finish('error', 'Unable to connect to relay channel.');
          } else if (status === 'CLOSED') {
            subscribed = false;
            finish('disconnected', null);
          }
        });
      });
    },

    async send(packet): Promise<void> {
      if (!channel) return;
      await channel.send({
        type: 'broadcast',
        event: 'hoot_alert',
        payload: packet,
      });
    },

    async updatePresence(selfPeer): Promise<void> {
      latestSelfPeer = { ...selfPeer };
      if (!channel || !subscribed) return;
      await channel.track(latestSelfPeer);
    },

    async disconnect(): Promise<void> {
      clearTimers();
      unbindVisibility();
      subscribed = false;
      if (!channel) return;
      const prev = channel;
      channel = null;
      try {
        await prev.untrack();
      } catch {
        // Ignore untrack error
      }
      await client.removeChannel(prev);
    },
  };
}

/**
 * End-to-end encrypted Mobile <-> PC cross-device alert relay.
 * Transmits ONLY compact alert metadata — zero audio is ever transmitted.
 */
export class DeviceRelay {
  private readonly selfPeerId: string;
  private readonly getSupabaseClient?: () => SupabaseClient | null;
  private readonly transportFactory?: (channelName: string) => RelayTransport;
  private readonly forceFallbackCrypto: boolean;
  private readonly stateListeners = new Set<(state: RelayState) => void>();
  private readonly alertListeners = new Set<(alert: AlertEvent) => void>();
  private readonly dismissListeners = new Set<(event: RelayDismissEvent) => void>();
  private readonly seenAlertIds: string[] = [];

  private state: RelayState;
  private accountUserId: string | null = null;
  private listening = false;
  private activeTransport: RelayTransport | null = null;
  private activeChannelName: string | null = null;
  private activeSecret: string | null = null;
  private connectSeq = 0;
  private disposed = false;

  constructor(options: DeviceRelayOptions = {}) {
    this.selfPeerId = options.deviceId ?? createPeerId();
    this.getSupabaseClient = options.getSupabaseClient;
    this.transportFactory = options.transportFactory;
    this.forceFallbackCrypto = Boolean(options.forceFallbackCrypto);

    this.state = {
      ...DEFAULT_RELAY_STATE,
      role: options.initialRole ?? DEFAULT_RELAY_STATE.role,
      deviceName: options.initialDeviceName?.trim() || DEFAULT_RELAY_STATE.deviceName,
      muteLocalWhileRelaying: Boolean(options.initialMuteLocalWhileRelaying),
      autoPairEnabled: options.initialAutoPairEnabled ?? DEFAULT_RELAY_STATE.autoPairEnabled,
      peers: [],
    };

    if (options.onStateChange) {
      this.stateListeners.add(options.onStateChange);
    }
    if (options.onRemoteAlert) {
      this.alertListeners.add(options.onRemoteAlert);
    }
    if (options.onRemoteDismiss) {
      this.dismissListeners.add(options.onRemoteDismiss);
    }
  }

  getSelfPeerId(): string {
    return this.selfPeerId;
  }

  getState(): RelayState {
    return {
      ...this.state,
      peers: this.state.peers.map((p) => ({ ...p })),
    };
  }

  subscribe(listener: (state: RelayState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onRemoteAlert(listener: (alert: AlertEvent) => void): () => void {
    this.alertListeners.add(listener);
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  onRemoteDismiss(listener: (event: RelayDismissEvent) => void): () => void {
    this.dismissListeners.add(listener);
    return () => {
      this.dismissListeners.delete(listener);
    };
  }

  setRole(role: DeviceRole): void {
    if (this.disposed || this.state.role === role) return;
    this.patch({ role });
    void this.pushPresenceUpdate();
  }

  setDeviceName(name: string): void {
    if (this.disposed) return;
    const trimmed = name.trim() || 'This Device';
    if (this.state.deviceName === trimmed) return;
    this.patch({ deviceName: trimmed });
    void this.pushPresenceUpdate();
  }

  setListening(listening: boolean): void {
    if (this.disposed || this.listening === listening) return;
    this.listening = listening;
    void this.pushPresenceUpdate();
  }

  setMuteLocalWhileRelaying(mute: boolean): void {
    if (this.disposed || this.state.muteLocalWhileRelaying === mute) return;
    this.patch({ muteLocalWhileRelaying: mute });
  }

  async setAutoPairEnabled(enabled: boolean): Promise<void> {
    if (this.disposed) return;
    if (this.state.autoPairEnabled !== enabled) {
      this.patch({ autoPairEnabled: enabled });
    }
    if (!enabled && this.state.mode === 'account') {
      await this.disconnectTransport();
      this.patch({
        mode: 'off',
        roomCode: null,
        status: 'disconnected',
        peers: [],
        errorMessage: null,
      });
      return;
    }
    if (enabled && this.accountUserId && this.state.mode === 'off') {
      await this.connectAccountChannel(this.accountUserId);
    }
  }

  async setAccountContext(userId: string | null): Promise<void> {
    if (this.disposed) return;
    this.accountUserId = userId;

    if (!userId) {
      if (this.state.mode === 'account') {
        await this.disconnectTransport();
        this.patch({
          mode: 'off',
          roomCode: null,
          status: 'disconnected',
          peers: [],
          errorMessage: null,
        });
      }
      return;
    }

    if (this.state.autoPairEnabled && this.state.mode !== 'room') {
      await this.connectAccountChannel(userId);
    }
  }

  async setMode(mode: RelayMode): Promise<void> {
    if (this.disposed) return;
    if (mode === 'off') {
      await this.disconnectTransport();
      this.patch({
        mode: 'off',
        autoPairEnabled: false,
        roomCode: null,
        status: 'disconnected',
        peers: [],
        errorMessage: null,
      });
      return;
    }

    if (mode === 'account') {
      if (!this.accountUserId) {
        this.patch({
          mode: 'off',
          status: 'error',
          errorMessage: 'Sign in to sync alerts across devices on your account.',
        });
        return;
      }
      this.patch({ autoPairEnabled: true });
      await this.connectAccountChannel(this.accountUserId);
      return;
    }

    // mode === 'room'
    if (this.state.roomCode) {
      this.patch({ mode: 'room', errorMessage: null });
      await this.connectChannel(`hoot-room-${this.state.roomCode}`, this.state.roomCode);
    } else {
      await this.createRoom();
    }
  }

  async createRoom(): Promise<string> {
    const code = generateRelayRoomCode();
    await this.joinRoom(code);
    return code;
  }

  async joinRoom(rawCode: string): Promise<void> {
    if (this.disposed) return;
    const code = normalizeRoomCode(rawCode);
    if (!code) {
      this.patch({
        status: 'error',
        errorMessage: 'Enter a valid 6-character room code.',
      });
      return;
    }

    this.patch({
      mode: 'room',
      roomCode: code,
      errorMessage: null,
    });
    await this.connectChannel(`hoot-room-${code}`, code);
  }

  async leaveRoom(): Promise<void> {
    if (this.disposed) return;
    if (this.state.mode === 'room' && this.accountUserId && this.state.autoPairEnabled) {
      await this.connectAccountChannel(this.accountUserId);
      return;
    }
    await this.disconnectTransport();
    this.patch({
      mode: 'off',
      roomCode: null,
      status: 'disconnected',
      peers: [],
      errorMessage: null,
    });
  }

  /**
   * Re-establishes an active account or Quick Room relay channel after an
   * offline drop or mobile background socket closure, or refreshes presence
   * if already connected.
   */
  async reconnectIfNeeded(): Promise<void> {
    if (this.disposed) return;
    if (this.state.mode === 'account') {
      if (!this.accountUserId || !this.state.autoPairEnabled) return;
      if (this.state.status === 'error' || this.state.status === 'disconnected') {
        await this.connectChannel(`hoot-acct-${this.accountUserId}`, `acct:${this.accountUserId}`);
        return;
      }
      if (this.state.status === 'connected') {
        await this.pushPresenceUpdate();
      }
      return;
    }
    if (this.state.mode === 'room' && this.state.roomCode) {
      if (this.state.status === 'error' || this.state.status === 'disconnected') {
        await this.connectChannel(`hoot-room-${this.state.roomCode}`, this.state.roomCode);
        return;
      }
      if (this.state.status === 'connected') {
        await this.pushPresenceUpdate();
      }
    }
  }

  private async connectAccountChannel(userId: string): Promise<void> {
    const channelName = `hoot-acct-${userId}`;
    const alreadyActive =
      this.state.mode === 'account' &&
      this.activeChannelName === channelName &&
      (this.state.status === 'connected' ||
        this.state.status === 'connecting' ||
        this.state.status === 'local_only');
    if (alreadyActive) {
      return;
    }
    this.patch({ mode: 'account', roomCode: null, errorMessage: null });
    await this.connectChannel(channelName, `acct:${userId}`);
  }

  /**
   * Encrypts and broadcasts alert metadata to connected peers.
   * Only fires when role is 'listener' or 'both' and relay is connected/local_only.
   */
  async publishAlert(alert: AlertEvent): Promise<boolean> {
    if (this.disposed) return false;
    if (alert.remote) return false;
    if (this.state.role === 'receiver') return false;
    if (
      !this.activeTransport ||
      !this.activeSecret ||
      (this.state.status !== 'connected' && this.state.status !== 'local_only')
    ) {
      return false;
    }

    const wireMessage: RelayWireAlertMessage = {
      kind: 'alert',
      senderId: this.selfPeerId,
      sourceDeviceName: this.state.deviceName,
      sentAtMs: Date.now(),
      alert: {
        id: alert.id,
        triggerId: alert.triggerId,
        ...(alert.categoryId ? { categoryId: alert.categoryId } : {}),
        label: alert.label,
        timestampMs: alert.timestampMs,
        confidence: alert.confidence,
        snrDb: alert.snrDb,
        latencyMs: alert.latencyMs,
        matchedLabel: alert.matchedLabel,
        explanation: alert.explanation,
        ...(alert.simulated ? { simulated: true } : {}),
      },
    };

    try {
      const packet = await encryptRelayPayload(wireMessage, this.activeSecret, {
        forceFallback: this.forceFallbackCrypto,
      });
      await this.activeTransport.send(packet);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Broadcasts an encrypted "Got it" / "Clear all" dismissal to paired devices
   * regardless of role so both Listener and Receiver clear the matching alert.
   */
  async publishDismiss(alertId?: string): Promise<boolean> {
    if (this.disposed) return false;
    if (
      !this.activeTransport ||
      !this.activeSecret ||
      (this.state.status !== 'connected' && this.state.status !== 'local_only')
    ) {
      return false;
    }

    const wireMessage: RelayWireDismissMessage = alertId
      ? {
          kind: 'dismiss',
          senderId: this.selfPeerId,
          sentAtMs: Date.now(),
          scope: 'single',
          alertId,
        }
      : {
          kind: 'dismiss',
          senderId: this.selfPeerId,
          sentAtMs: Date.now(),
          scope: 'all',
        };

    try {
      const packet = await encryptRelayPayload(wireMessage, this.activeSecret, {
        forceFallback: this.forceFallbackCrypto,
      });
      await this.activeTransport.send(packet);
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.disconnectTransport();
    this.stateListeners.clear();
    this.alertListeners.clear();
    this.dismissListeners.clear();
  }

  private buildSelfPeer(): RelayPeer {
    return {
      id: this.selfPeerId,
      name: this.state.deviceName,
      role: this.state.role,
      listening: this.listening,
      lastSeenMs: Date.now(),
    };
  }

  private resolveTransport(channelName: string): RelayTransport {
    if (this.transportFactory) {
      return this.transportFactory(channelName);
    }
    const client = this.getSupabaseClient?.() ?? null;
    if (client) {
      return createSupabaseRelayTransport(client);
    }
    return createBroadcastChannelRelayTransport();
  }

  private async connectChannel(channelName: string, secret: string): Promise<void> {
    const seq = ++this.connectSeq;
    await this.disconnectTransport();
    if (this.disposed || seq !== this.connectSeq) return;

    this.activeChannelName = channelName;
    this.activeSecret = secret;
    this.patch({ status: 'connecting', peers: [], errorMessage: null });

    const transport = this.resolveTransport(channelName);
    if (
      transport.kind === 'supabase' &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      this.activeChannelName = null;
      this.activeSecret = null;
      this.patch({
        status: 'error',
        errorMessage: 'You are offline. Reconnect to pair across devices.',
      });
      return;
    }
    this.activeTransport = transport;

    try {
      const status = await transport.connect(channelName, this.buildSelfPeer(), {
        onBroadcast: (packet) => {
          if (this.disposed || seq !== this.connectSeq) return;
          void this.handleIncomingPacket(packet);
        },
        onPeersChange: (peers) => {
          if (this.disposed || seq !== this.connectSeq) return;
          this.patch({ peers });
        },
        onStatusChange: (nextStatus, err) => {
          if (this.disposed || seq !== this.connectSeq) return;
          this.patch({ status: nextStatus, errorMessage: err ?? null });
        },
      });
      if (this.disposed || seq !== this.connectSeq) {
        await transport.disconnect().catch(() => undefined);
        return;
      }
      if (this.state.status !== status) {
        this.patch({ status });
      }
    } catch (err) {
      if (this.disposed || seq !== this.connectSeq) return;
      this.patch({
        status: 'error',
        errorMessage: err instanceof Error ? err.message : 'Failed to connect relay channel.',
      });
    }
  }

  private async disconnectTransport(): Promise<void> {
    const prev = this.activeTransport;
    this.activeTransport = null;
    this.activeChannelName = null;
    this.activeSecret = null;
    if (prev) {
      try {
        await prev.disconnect();
      } catch {
        // Ignore transport teardown errors
      }
    }
  }

  private async pushPresenceUpdate(): Promise<void> {
    if (!this.activeTransport || !this.activeChannelName) return;
    try {
      await this.activeTransport.updatePresence(this.buildSelfPeer());
    } catch {
      // Ignore transient presence errors
    }
  }

  private async handleIncomingPacket(packet: EncryptedRelayPacket): Promise<void> {
    if (this.disposed || !this.activeSecret) return;

    const decoded = await decryptRelayPayload(packet, this.activeSecret);
    if (!decoded || this.disposed) return;
    if (decoded.senderId === this.selfPeerId) return;

    if (decoded.kind === 'dismiss') {
      const dismissEvent: RelayDismissEvent =
        decoded.scope === 'all'
          ? { scope: 'all' }
          : { scope: 'single', alertId: decoded.alertId };
      for (const listener of this.dismissListeners) {
        try {
          listener(dismissEvent);
        } catch {
          // Isolate listener errors
        }
      }
      return;
    }

    if (this.state.role === 'listener') return;

    const alertId = decoded.alert.id;
    if (this.seenAlertIds.includes(alertId)) return;
    this.seenAlertIds.push(alertId);
    if (this.seenAlertIds.length > MAX_SEEN_ALERT_IDS) {
      this.seenAlertIds.shift();
    }

    const remoteEvent: AlertEvent = {
      id: decoded.alert.id,
      triggerId: decoded.alert.triggerId,
      ...(decoded.alert.categoryId ? { categoryId: decoded.alert.categoryId } : {}),
      label: decoded.alert.label,
      timestampMs: decoded.alert.timestampMs,
      confidence: decoded.alert.confidence,
      snrDb: decoded.alert.snrDb,
      latencyMs: decoded.alert.latencyMs,
      matchedLabel: decoded.alert.matchedLabel,
      explanation: decoded.alert.explanation,
      ...(decoded.alert.simulated ? { simulated: true } : {}),
      remote: true,
      sourceDeviceName: decoded.sourceDeviceName || 'Paired Device',
    };

    for (const listener of this.alertListeners) {
      try {
        listener(remoteEvent);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private patch(next: Partial<RelayState>): void {
    this.state = { ...this.state, ...next };
    const snap = this.getState();
    for (const listener of this.stateListeners) {
      try {
        listener(snap);
      } catch {
        // Isolate listener errors
      }
    }
  }
}
