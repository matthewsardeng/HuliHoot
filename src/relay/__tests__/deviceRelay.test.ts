import { describe, expect, it, vi } from 'vitest';
import type { AlertEvent } from '../../audio/types';
import type { RelayPeer, RelayStatus } from '../../contracts/hootContract';
import {
  createSupabaseRelayTransport,
  decryptRelayPayload,
  DeviceRelay,
  encryptRelayPayload,
  extractPairCodeFromQrPayload,
  generateRelayRoomCode,
  normalizeRoomCode,
  type EncryptedRelayPacket,
  type RelayDismissEvent,
  type RelayTransport,
  type RelayTransportHandlers,
  type RelayWireAlertMessage,
} from '../deviceRelay';

function makeAlert(overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id: 'evt-relay-1',
    triggerId: 'knock',
    categoryId: 'doors',
    label: 'Door knock',
    timestampMs: 1_760_000_000_000,
    confidence: 0.88,
    snrDb: 18.2,
    latencyMs: 12,
    matchedLabel: 'Knock',
    explanation: 'Door knock detected',
    ...overrides,
  };
}

class InMemoryRelayBus {
  private readonly channels = new Map<
    string,
    Map<string, { peer: RelayPeer; handlers: RelayTransportHandlers }>
  >();

  createTransportFactory(): (channelName: string) => RelayTransport {
    const channels = this.channels;
    return () => {
      let currentChannel = '';
      let currentPeerId = '';

      const broadcastPeers = (channelName: string) => {
        const room = channels.get(channelName);
        if (!room) return;
        for (const [peerId, entry] of room.entries()) {
          const others: RelayPeer[] = [];
          for (const [otherId, otherEntry] of room.entries()) {
            if (otherId !== peerId) {
              others.push({ ...otherEntry.peer });
            }
          }
          entry.handlers.onPeersChange(others);
        }
      };

      return {
        kind: 'custom',
        async connect(channelName, selfPeer, handlers): Promise<RelayStatus> {
          currentChannel = channelName;
          currentPeerId = selfPeer.id;
          let room = channels.get(channelName);
          if (!room) {
            room = new Map();
            channels.set(channelName, room);
          }
          room.set(selfPeer.id, { peer: { ...selfPeer }, handlers });
          handlers.onStatusChange('connected', null);
          broadcastPeers(channelName);
          return 'connected';
        },
        async send(packet: EncryptedRelayPacket): Promise<void> {
          const room = channels.get(currentChannel);
          if (!room) return;
          for (const [peerId, entry] of room.entries()) {
            if (peerId !== currentPeerId) {
              entry.handlers.onBroadcast(packet);
            }
          }
        },
        async updatePresence(selfPeer: RelayPeer): Promise<void> {
          const room = channels.get(currentChannel);
          const entry = room?.get(currentPeerId);
          if (!entry) return;
          entry.peer = { ...selfPeer };
          broadcastPeers(currentChannel);
        },
        async disconnect(): Promise<void> {
          const room = channels.get(currentChannel);
          if (room) {
            room.delete(currentPeerId);
            broadcastPeers(currentChannel);
            if (room.size === 0) {
              channels.delete(currentChannel);
            }
          }
        },
      };
    };
  }
}

describe('DeviceRelay E2E crypto & room codes', () => {
  it('generates and normalizes 6-character uppercase room codes and parses QR payloads', () => {
    const code = generateRelayRoomCode();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect(normalizeRoomCode(' k7m-4qp ')).toBe('K7M4QP');
    expect(normalizeRoomCode('abc')).toBeNull();

    expect(extractPairCodeFromQrPayload('https://hulihoot.vercel.app/?pair=K7M4QP')).toBe('K7M4QP');
    expect(extractPairCodeFromQrPayload('http://localhost:5173/?foo=1&pair=h9p-2qx')).toBe('H9P2QX');
    expect(extractPairCodeFromQrPayload('?pair=ABC123')).toBe('ABC123');
    expect(extractPairCodeFromQrPayload('abc123')).toBe('ABC123');
    expect(extractPairCodeFromQrPayload('https://example.com/unrelated')).toBeNull();
    expect(extractPairCodeFromQrPayload('https://hulihoot.vercel.app/?pair=short')).toBeNull();
    expect(extractPairCodeFromQrPayload('')).toBeNull();
  });

  it('round-trips AES-GCM-256 encrypted payloads and rejects wrong room codes', async () => {
    const message: RelayWireAlertMessage = {
      kind: 'alert',
      senderId: 'peer-phone',
      sourceDeviceName: 'Bedroom Phone',
      sentAtMs: 1_760_000_000_000,
      alert: makeAlert(),
    };

    const packet = await encryptRelayPayload(message, 'K7M4QP');
    expect(packet.v).toBe(1);
    expect(packet.iv.length).toBeGreaterThan(8);
    expect(packet.ct.length).toBeGreaterThan(16);
    expect(packet.ct).not.toContain('Door knock');

    const decoded = await decryptRelayPayload(packet, 'K7M4QP');
    expect(decoded).toEqual(message);

    const wrongCode = await decryptRelayPayload(packet, 'WRONG9');
    expect(wrongCode).toBeNull();
  });

  it('rejects non-AES-GCM packets and tampered ciphertext', async () => {
    const message: RelayWireAlertMessage = {
      kind: 'alert',
      senderId: 'peer-1',
      sourceDeviceName: 'Kitchen Tablet',
      sentAtMs: 1_760_000_000_000,
      alert: makeAlert({ id: 'evt-fb-1', triggerId: 'smoke_fire', label: 'Smoke & fire alarm' }),
    };

    const packet = await encryptRelayPayload(message, 'H9P2QX');
    expect(packet.alg).toBe('aes-gcm');
    expect(packet.ct).not.toContain('Smoke');

    expect(
      await decryptRelayPayload({ ...packet, alg: 'fallback' as 'aes-gcm' }, 'H9P2QX'),
    ).toBeNull();
    expect(await decryptRelayPayload(packet, 'BADKEY')).toBeNull();
    expect(
      await decryptRelayPayload({ ...packet, ct: packet.ct.slice(0, -2) + 'AA' }, 'H9P2QX'),
    ).toBeNull();
  });

  it('fails closed when Web Crypto subtle is unavailable', async () => {
    const message: RelayWireAlertMessage = {
      kind: 'alert',
      senderId: 'peer-1',
      sourceDeviceName: 'Kitchen Tablet',
      sentAtMs: 1_760_000_000_000,
      alert: makeAlert({ id: 'evt-nocrypto', triggerId: 'knock', label: 'Door knock' }),
    };

    vi.stubGlobal('crypto', {});
    try {
      await expect(encryptRelayPayload(message, 'H9P2QX')).rejects.toThrow(
        /Web Crypto API unavailable/i,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('DeviceRelay routing & presence', () => {
  it('routes encrypted alerts from Listener phone to Receiver PC and tracks peer presence', async () => {
    const bus = new InMemoryRelayBus();
    const receivedOnPc: AlertEvent[] = [];
    const receivedOnPhone: AlertEvent[] = [];

    const phone = new DeviceRelay({
      deviceId: 'phone-1',
      initialRole: 'listener',
      initialDeviceName: 'Doorway Phone',
      transportFactory: bus.createTransportFactory(),
      onRemoteAlert: (alert) => receivedOnPhone.push(alert),
    });

    const pc = new DeviceRelay({
      deviceId: 'pc-1',
      initialRole: 'receiver',
      initialDeviceName: 'Gaming PC',
      transportFactory: bus.createTransportFactory(),
      onRemoteAlert: (alert) => receivedOnPc.push(alert),
    });

    const code = await phone.createRoom();
    await pc.joinRoom(code);

    expect(phone.getState().status).toBe('connected');
    expect(pc.getState().status).toBe('connected');
    expect(phone.getState().peers).toHaveLength(1);
    expect(phone.getState().peers[0].name).toBe('Gaming PC');
    expect(pc.getState().peers).toHaveLength(1);
    expect(pc.getState().peers[0].name).toBe('Doorway Phone');

    // Presence update propagates listening state
    phone.setListening(true);
    await Promise.resolve();
    expect(pc.getState().peers[0].listening).toBe(true);

    // Phone publishes alert -> PC receives it as remote
    const published = await phone.publishAlert(makeAlert({ id: 'evt-knock-99' }));
    expect(published).toBe(true);
    await vi.waitFor(() => expect(receivedOnPc).toHaveLength(1), { timeout: 2000 });
    expect(receivedOnPc[0].id).toBe('evt-knock-99');
    expect(receivedOnPc[0].remote).toBe(true);
    expect(receivedOnPc[0].sourceDeviceName).toBe('Doorway Phone');

    // Receiver role cannot publish alerts
    const pcPublished = await pc.publishAlert(makeAlert({ id: 'evt-pc-2' }));
    expect(pcPublished).toBe(false);
    expect(receivedOnPhone).toHaveLength(0);

    await phone.leaveRoom();
    expect(pc.getState().peers).toHaveLength(0);

    phone.dispose();
    pc.dispose();
  });

  it('rejects packets encrypted with a different secret even on the same transport', async () => {
    let deliveredHandler: RelayTransportHandlers | null = null;
    const received: AlertEvent[] = [];

    const relay = new DeviceRelay({
      deviceId: 'pc-rx',
      initialRole: 'receiver',
      transportFactory: () => ({
        kind: 'custom',
        async connect(_ch, _self, handlers) {
          deliveredHandler = handlers;
          handlers.onStatusChange('connected', null);
          return 'connected';
        },
        async send() {},
        async updatePresence() {},
        async disconnect() {},
      }),
      onRemoteAlert: (alert) => received.push(alert),
    });

    await relay.joinRoom('K7M4QP');
    const wrongPacket = await encryptRelayPayload(
      {
        kind: 'alert',
        senderId: 'intruder',
        sourceDeviceName: 'Unknown',
        sentAtMs: Date.now(),
        alert: makeAlert({ id: 'evt-bad' }),
      },
      'ZZZZ99',
    );

    deliveredHandler!.onBroadcast(wrongPacket);
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(0);

    relay.dispose();
  });

  it('connects to account channel hoot-acct-${userId} in account mode', async () => {
    const connectedChannels: string[] = [];
    const relay = new DeviceRelay({
      deviceId: 'dev-acct',
      transportFactory: (ch) => {
        connectedChannels.push(ch);
        return {
          kind: 'custom',
          async connect(_ch, _self, handlers) {
            handlers.onStatusChange('connected', null);
            return 'connected';
          },
          async send() {},
          async updatePresence() {},
          async disconnect() {},
        };
      },
    });

    await relay.setAccountContext('user-abc-123');
    await relay.setMode('account');
    expect(connectedChannels).toEqual(['hoot-acct-user-abc-123']);
    expect(relay.getState().mode).toBe('account');
    expect(relay.getState().status).toBe('connected');

    relay.dispose();
  });

  it('auto-pairs on sign-in, returns to account auto-pair when leaving a Quick Room, and syncs Got it / Clear all across roles', async () => {
    const bus = new InMemoryRelayBus();
    const phoneDismisses: RelayDismissEvent[] = [];
    const pcDismisses: RelayDismissEvent[] = [];

    const phone = new DeviceRelay({
      deviceId: 'phone-auto',
      initialRole: 'listener',
      initialDeviceName: 'Bedroom Phone',
      transportFactory: bus.createTransportFactory(),
      onRemoteDismiss: (evt) => phoneDismisses.push(evt),
    });

    const pc = new DeviceRelay({
      deviceId: 'pc-auto',
      initialRole: 'receiver',
      initialDeviceName: 'Desk PC',
      transportFactory: bus.createTransportFactory(),
      onRemoteDismiss: (evt) => pcDismisses.push(evt),
    });

    // Both devices sign into the same account -> auto-pair connects automatically
    await phone.setAccountContext('user-shared-99');
    await pc.setAccountContext('user-shared-99');

    expect(phone.getState().mode).toBe('account');
    expect(pc.getState().mode).toBe('account');
    expect(phone.getState().peers).toHaveLength(1);
    expect(phone.getState().peers[0].name).toBe('Desk PC');
    expect(pc.getState().peers).toHaveLength(1);
    expect(pc.getState().peers[0].name).toBe('Bedroom Phone');

    // Receiver taps "Got it" -> Listener receives single dismiss even though role === 'listener'
    expect(await pc.publishDismiss('evt-door-1')).toBe(true);
    await vi.waitFor(() => expect(phoneDismisses).toHaveLength(1), { timeout: 2000 });
    expect(phoneDismisses[0]).toEqual({ scope: 'single', alertId: 'evt-door-1' });
    expect(pcDismisses).toHaveLength(0);

    // Listener taps "Clear all" -> Receiver receives 'all' dismiss
    expect(await phone.publishDismiss()).toBe(true);
    await vi.waitFor(() => expect(pcDismisses).toHaveLength(1), { timeout: 2000 });
    expect(pcDismisses[0]).toEqual({ scope: 'all' });

    // Join a temporary Quick Room -> leaving it returns to Account Auto-Pair
    await pc.joinRoom('ROOM42');
    expect(pc.getState().mode).toBe('room');
    expect(pc.getState().roomCode).toBe('ROOM42');
    expect(phone.getState().peers).toHaveLength(0);

    await pc.leaveRoom();
    expect(pc.getState().mode).toBe('account');
    expect(pc.getState().roomCode).toBeNull();
    expect(phone.getState().peers).toHaveLength(1);
    expect(pc.getState().peers).toHaveLength(1);

    phone.dispose();
    pc.dispose();
  });

  it('deduplicates Supabase presence peers across sync/join/leave and tracks latest peer state on SUBSCRIBED', async () => {
    const presenceHandlers: Record<string, Array<() => void>> = {};
    let subscribeCb: ((status: string) => void) | null = null;
    const trackedPayloads: RelayPeer[] = [];
    let presenceStateObj: Record<string, Array<Partial<RelayPeer>>> = {};

    const fakeChannel = {
      on: vi.fn((type: string, filter: { event: string }, cb: () => void) => {
        if (type === 'presence') {
          presenceHandlers[filter.event] = presenceHandlers[filter.event] ?? [];
          presenceHandlers[filter.event].push(cb);
        }
        return fakeChannel;
      }),
      subscribe: vi.fn((cb: (status: string) => void) => {
        subscribeCb = cb;
        return fakeChannel;
      }),
      track: vi.fn(async (payload: RelayPeer) => {
        trackedPayloads.push({ ...payload });
        return 'ok';
      }),
      untrack: vi.fn(async () => 'ok'),
      presenceState: vi.fn(() => presenceStateObj),
      send: vi.fn(async () => 'ok'),
    };
    const fakeClient = {
      channel: vi.fn(() => fakeChannel),
      removeChannel: vi.fn(async () => 'ok'),
    };

    const transport = createSupabaseRelayTransport(fakeClient as never);
    const seenPeers: RelayPeer[][] = [];
    const connectPromise = transport.connect(
      'hoot-acct-u1',
      { id: 'self-1', name: 'Phone', role: 'both', listening: false, lastSeenMs: 100 },
      {
        onBroadcast: () => {},
        onPeersChange: (peers) => seenPeers.push(peers),
        onStatusChange: () => {},
      },
    );

    // Update peer name BEFORE SUBSCRIBED resolves
    await transport.updatePresence({
      id: 'self-1',
      name: 'Living Room Phone',
      role: 'listener',
      listening: true,
      lastSeenMs: 200,
    });

    presenceStateObj = {
      'self-1': [{ id: 'self-1', name: 'Living Room Phone', role: 'listener', listening: true, lastSeenMs: 200 }],
      'peer-2': [
        { id: 'peer-2', name: 'Old Name', role: 'receiver', listening: false, lastSeenMs: 100 },
        { id: 'peer-2', name: 'Gaming PC', role: 'receiver', listening: false, lastSeenMs: 300 },
      ],
    };

    subscribeCb!('SUBSCRIBED');
    expect(await connectPromise).toBe('connected');
    await Promise.resolve();
    await Promise.resolve();

    expect(trackedPayloads.length).toBeGreaterThanOrEqual(1);
    expect(trackedPayloads[0].name).toBe('Living Room Phone');
    expect(trackedPayloads[0].listening).toBe(true);
    expect(fakeClient.channel).toHaveBeenCalledWith(
      'hoot-acct-u1',
      expect.objectContaining({
        config: expect.objectContaining({
          presence: { key: 'self-1', enabled: true },
        }),
      }),
    );

    // Duplicate entries for peer-2 should be deduplicated to the newest entry
    presenceHandlers.join?.forEach((fn) => fn());
    const latestPeers = seenPeers[seenPeers.length - 1];
    expect(latestPeers).toHaveLength(1);
    expect(latestPeers[0].id).toBe('peer-2');
    expect(latestPeers[0].name).toBe('Gaming PC');

    await transport.disconnect();
  });

  it('normalizes blank device name to This Device and preserves multi-word names', () => {
    const relay = new DeviceRelay({ deviceId: 'dev-name' });
    relay.setDeviceName('  Living Room Phone  ');
    expect(relay.getState().deviceName).toBe('Living Room Phone');
    relay.setDeviceName('   ');
    expect(relay.getState().deviceName).toBe('This Device');
    relay.dispose();
  });

  it('reports offline error immediately when Supabase transport connects while offline', async () => {
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    try {
      const relay = new DeviceRelay({
        deviceId: 'dev-offline',
        transportFactory: () => ({
          kind: 'supabase',
          async connect() {
            throw new Error('should not be called while offline');
          },
          async send() {},
          async updatePresence() {},
          async disconnect() {},
        }),
      });
      await relay.joinRoom('K7M4QP');
      expect(relay.getState().status).toBe('error');
      expect(relay.getState().errorMessage).toMatch(/offline/i);
      relay.dispose();
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNav,
      });
    }
  });

  it('extracts pair codes from case-insensitive query and hash URLs and reconnects after channel error', async () => {
    expect(extractPairCodeFromQrPayload('https://hulihoot.vercel.app/?PAIR=ab12cd')).toBe('AB12CD');
    expect(extractPairCodeFromQrPayload('https://hulihoot.vercel.app/#pair=k7m4qp')).toBe('K7M4QP');
    expect(extractPairCodeFromQrPayload('https://hulihoot.vercel.app/#foo=1&PAIR=z9x8c7')).toBe('Z9X8C7');

    let attempts = 0;
    let statusCb: ((status: 'connected' | 'error' | 'disconnected', err?: string | null) => void) | null = null;
    const relay = new DeviceRelay({
      deviceId: 'dev-reconnect',
      transportFactory: () => ({
        kind: 'custom',
        async connect(_channelName, _selfPeer, handlers) {
          attempts += 1;
          statusCb = handlers.onStatusChange;
          if (attempts === 1) {
            handlers.onStatusChange('connected', null);
            return 'connected';
          }
          handlers.onStatusChange('connected', null);
          return 'connected';
        },
        async send() {},
        async updatePresence() {},
        async disconnect() {},
      }),
    });

    await relay.setAccountContext('user-reconnect');
    expect(relay.getState().status).toBe('connected');
    expect(attempts).toBe(1);

    // Simulate mobile sleep / network channel drop
    statusCb!('error', 'Socket dropped');
    expect(relay.getState().status).toBe('error');

    await relay.reconnectIfNeeded();
    expect(attempts).toBe(2);
    expect(relay.getState().status).toBe('connected');
    relay.dispose();
  });
});
