import { describe, expect, it } from 'vitest';
import { createDefaultBaseline, DSP_BAND_COUNT } from '../../audio/dspEngine';
import type { AlertEvent, CustomFingerprint } from '../../audio/types';
import {
  HootDb,
  HOOT_DB_NAME,
  MAX_LOCAL_ALERTS,
  type StoredLocalPreferences,
} from '../hootDb';

class FakeRequest<T> {
  result!: T;
  error: DOMException | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null = null;
  onblocked: ((ev: Event) => void) | null = null;

  succeed(value: T): void {
    this.result = value;
    queueMicrotask(() => {
      this.onsuccess?.({ target: this } as unknown as Event);
    });
  }

  fail(err: DOMException): void {
    this.error = err;
    queueMicrotask(() => {
      this.onerror?.({ target: this } as unknown as Event);
    });
  }
}

class FakeObjectStore {
  readonly data: Map<string, unknown>;
  readonly keyPath: string | null;

  constructor(data: Map<string, unknown>, keyPath: string | null) {
    this.data = data;
    this.keyPath = keyPath;
  }

  private resolveKey(value: unknown, explicitKey?: IDBValidKey): string {
    if (explicitKey !== undefined) {
      return String(explicitKey);
    }
    if (this.keyPath && value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return String(record[this.keyPath]);
    }
    throw new Error('Missing key for FakeObjectStore');
  }

  get(key: IDBValidKey): FakeRequest<unknown> {
    const req = new FakeRequest<unknown>();
    const found = this.data.get(String(key));
    req.succeed(found === undefined ? undefined : structuredClone(found));
    return req;
  }

  getAll(): FakeRequest<unknown[]> {
    const req = new FakeRequest<unknown[]>();
    const values = Array.from(this.data.values()).map((v) => structuredClone(v));
    req.succeed(values);
    return req;
  }

  put(value: unknown, key?: IDBValidKey): FakeRequest<IDBValidKey> {
    const req = new FakeRequest<IDBValidKey>();
    const resolvedKey = this.resolveKey(value, key);
    this.data.set(resolvedKey, structuredClone(value));
    req.succeed(resolvedKey);
    return req;
  }

  delete(key: IDBValidKey): FakeRequest<undefined> {
    const req = new FakeRequest<undefined>();
    this.data.delete(String(key));
    req.succeed(undefined);
    return req;
  }

  clear(): FakeRequest<undefined> {
    const req = new FakeRequest<undefined>();
    this.data.clear();
    req.succeed(undefined);
    return req;
  }
}

class FakeTransaction {
  oncomplete: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;
  error: DOMException | null = null;
  private readonly stores: Map<string, { data: Map<string, unknown>; keyPath: string | null }>;
  private scheduled = false;

  constructor(stores: Map<string, { data: Map<string, unknown>; keyPath: string | null }>) {
    this.stores = stores;
  }

  objectStore(name: string): FakeObjectStore {
    const spec = this.stores.get(name);
    if (!spec) {
      throw new DOMException(`Store ${name} not found`, 'NotFoundError');
    }
    this.scheduleComplete();
    return new FakeObjectStore(spec.data, spec.keyPath);
  }

  private scheduleComplete(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      queueMicrotask(() => {
        this.oncomplete?.({ target: this } as unknown as Event);
      });
    });
  }
}

class FakeDatabase {
  readonly stores = new Map<string, { data: Map<string, unknown>; keyPath: string | null }>();
  version = 0;
  closed = false;

  readonly objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  };

  createObjectStore(name: string, options?: IDBObjectStoreParameters): FakeObjectStore {
    const keyPath = typeof options?.keyPath === 'string' ? options.keyPath : null;
    const spec = { data: new Map<string, unknown>(), keyPath };
    this.stores.set(name, spec);
    return new FakeObjectStore(spec.data, keyPath);
  }

  transaction(_storeNames: string | string[]): FakeTransaction {
    return new FakeTransaction(this.stores);
  }

  close(): void {
    this.closed = true;
  }
}

class FakeIndexedDbFactory {
  readonly databases = new Map<string, FakeDatabase>();
  failOpenWith: DOMException | null = null;
  throwOnOpen = false;

  open(name: string, version = 1): FakeRequest<FakeDatabase> {
    if (this.throwOnOpen) {
      throw new DOMException('IndexedDB blocked in private mode', 'SecurityError');
    }
    const req = new FakeRequest<FakeDatabase>();
    if (this.failOpenWith) {
      req.fail(this.failOpenWith);
      return req;
    }

    let db = this.databases.get(name);
    const needsUpgrade = !db || db.version < version;
    if (!db) {
      db = new FakeDatabase();
      this.databases.set(name, db);
    }
    db.closed = false;

    queueMicrotask(() => {
      req.result = db!;
      if (needsUpgrade) {
        const oldVersion = db!.version;
        db!.version = version;
        req.onupgradeneeded?.({
          target: req,
          oldVersion,
          newVersion: version,
        } as unknown as IDBVersionChangeEvent);
      }
      req.onsuccess?.({ target: req } as unknown as Event);
    });
    return req;
  }
}

function makeSampleAlert(seq: number, overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id: `alert-${seq}`,
    triggerId: 'knock',
    label: 'Door Knock',
    timestampMs: 1_700_000_000_000 + seq * 1000,
    confidence: 0.87,
    snrDb: 19.4,
    latencyMs: 6.2,
    matchedLabel: 'Knock',
    explanation: 'Door Knock • +19 dB • 87%',
    ...overrides,
  };
}

function makeSampleFingerprint(overrides: Partial<CustomFingerprint> = {}): CustomFingerprint {
  return {
    id: 'fp-mug-1',
    label: 'Desk Mug Clink',
    createdAtMs: 1_700_000_005_000,
    vector: Array.from({ length: DSP_BAND_COUNT }, (_, i) => (i === 12 ? 0.9 : 0.05)),
    peakSnrDb: 21.5,
    activeFrameCount: 22,
    quality: 'good',
    qualityMessage: 'Clear sound captured.',
    ...overrides,
  };
}

describe('HootDb local IndexedDB persistence', () => {
  it('persists and reloads preferences, baseline, 32-band custom vector, and alerts across instances', async () => {
    const factory = new FakeIndexedDbFactory();
    const db1 = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    const baseline = createDefaultBaseline(-54.2);
    baseline.calibratedAtMs = 1_700_000_001_234;
    baseline.bandFloorDb[0] = -60.5;
    baseline.bandFloorDb[31] = -49.25;

    const prefs: Partial<StoredLocalPreferences> = {
      presetId: 'fan_ac',
      outputMode: 'chime',
      enabledTriggers: {
        knock: true,
        doorbell: true,
        alarm: true,
        attention: true,
        custom: true,
      },
      sensitivityOffsets: {
        knock: 0.08,
        doorbell: -0.04,
        alarm: 0,
        attention: 0.12,
        custom: -0.08,
      },
      baseline,
    };

    const fingerprint = makeSampleFingerprint();
    const alert1 = makeSampleAlert(1);
    const alert2 = makeSampleAlert(2, { triggerId: 'doorbell', label: 'Doorbell & Ring' });

    await db1.savePreferences(prefs);
    await db1.saveCustomFingerprint(fingerprint);
    await db1.saveAlert(alert1);
    await db1.saveAlert(alert2);
    expect(db1.isPersistent()).toBe(true);
    db1.close();

    const db2 = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    const loaded = await db2.loadAll();

    expect(loaded.preferences.presetId).toBe('fan_ac');
    expect(loaded.preferences.outputMode).toBe('chime');
    expect(loaded.preferences.delivery.chimeEnabled).toBe(true);
    expect(loaded.preferences.enabledTriggers.clap_snap).toBe(true);
    expect(loaded.preferences.sensitivityOffsets.knock).toBe(0.08);
    expect(loaded.preferences.sensitivityOffsets.doorbell).toBe(-0.04);
    expect(loaded.preferences.baseline.floorRmsDb).toBeCloseTo(-54.2, 2);
    expect(loaded.preferences.baseline.calibratedAtMs).toBe(1_700_000_001_234);
    expect(loaded.preferences.baseline.bandFloorDb).toBeInstanceOf(Float32Array);
    expect(loaded.preferences.baseline.bandFloorDb.length).toBe(DSP_BAND_COUNT);
    expect(loaded.preferences.baseline.bandFloorDb[0]).toBeCloseTo(-60.5, 2);
    expect(loaded.preferences.baseline.bandFloorDb[31]).toBeCloseTo(-49.25, 2);

    expect(loaded.customFingerprint).toEqual(fingerprint);
    expect(loaded.recentAlerts.map((a) => a.id)).toEqual(['alert-2', 'alert-1']);
    db2.close();
  });

  it('enforces zero raw audio storage by stripping non-metadata fields and rejecting malformed vectors', async () => {
    const factory = new FakeIndexedDbFactory();
    const db = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    const taintedFingerprint = {
      ...makeSampleFingerprint(),
      rawAudio: new Float32Array([0.1, 0.2, 0.3]),
      audioBlob: new Uint8Array([1, 2, 3]),
      pcm: [0.5, -0.5],
    } as unknown as CustomFingerprint;

    await db.saveCustomFingerprint(taintedFingerprint);

    const taintedAlert = {
      ...makeSampleAlert(10),
      rawAudio: new Float32Array([0.9, -0.9]),
      transcript: 'should never be stored',
      audioUrl: 'blob:unsafe',
    } as unknown as AlertEvent;

    await db.saveAlert(taintedAlert);

    const rawDb = factory.databases.get(HOOT_DB_NAME)!;
    for (const storeSpec of rawDb.stores.values()) {
      for (const value of storeSpec.data.values()) {
        const serialized = JSON.stringify(value);
        expect(serialized).not.toContain('rawAudio');
        expect(serialized).not.toContain('audioBlob');
        expect(serialized).not.toContain('transcript');
        expect(serialized).not.toContain('audioUrl');
        expect(serialized).not.toContain('"pcm"');
      }
    }

    const badVectorFp = makeSampleFingerprint({ vector: [0.1, 0.2, 0.3] });
    await expect(db.saveCustomFingerprint(badVectorFp)).rejects.toThrow(/32/);

    const nanVectorFp = makeSampleFingerprint({
      vector: Array.from({ length: DSP_BAND_COUNT }, (_, i) => (i === 0 ? Number.NaN : 0.1)),
    });
    await expect(db.saveCustomFingerprint(nanVectorFp)).rejects.toThrow(/finite/i);

    db.close();
  });

  it('caps stored alert log to MAX_LOCAL_ALERTS, updates false-alarm flags, and supports clearLocalAlerts()', async () => {
    const factory = new FakeIndexedDbFactory();
    const db = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    for (let i = 1; i <= MAX_LOCAL_ALERTS + 10; i += 1) {
      await db.saveAlert(makeSampleAlert(i));
    }

    const afterInsert = await db.loadAlerts();
    expect(afterInsert).toHaveLength(MAX_LOCAL_ALERTS);
    expect(afterInsert[0].id).toBe(`alert-${MAX_LOCAL_ALERTS + 10}`);
    expect(afterInsert[afterInsert.length - 1].id).toBe('alert-11');

    await db.setAlertFalseAlarm(afterInsert[0].id, true);
    const afterMark = await db.loadAlerts();
    expect(afterMark[0].markedFalseAlarm).toBe(true);

    await db.setAlertFalseAlarm(afterInsert[0].id, false);
    const afterUndo = await db.loadAlerts();
    expect(afterUndo[0].markedFalseAlarm).toBe(false);

    await db.clearLocalAlerts();
    expect(await db.loadAlerts()).toEqual([]);

    await db.saveCustomFingerprint(makeSampleFingerprint());
    await db.saveCustomFingerprint(null);
    expect((await db.loadAll()).customFingerprint).toBeNull();
    db.close();
  });

  it('degrades cleanly to in-memory storage when IndexedDB is unavailable or blocked', async () => {
    const unavailableDb = new HootDb({ indexedDB: null });
    await unavailableDb.savePreferences({ presetId: 'noisy_cafe' });
    await unavailableDb.saveAlert(makeSampleAlert(1));
    await unavailableDb.saveCustomFingerprint(makeSampleFingerprint());

    expect(unavailableDb.isPersistent()).toBe(false);
    const loaded1 = await unavailableDb.loadAll();
    expect(loaded1.preferences.presetId).toBe('noisy_cafe');
    expect(loaded1.recentAlerts).toHaveLength(1);
    expect(loaded1.customFingerprint?.label).toBe('Desk Mug Clink');

    await unavailableDb.clearLocalAlerts();
    expect(await unavailableDb.loadAlerts()).toEqual([]);

    const blockedFactory = new FakeIndexedDbFactory();
    blockedFactory.throwOnOpen = true;
    const blockedDb = new HootDb({ indexedDB: blockedFactory as unknown as IDBFactory });
    await blockedDb.savePreferences({ outputMode: 'chime' });
    expect(blockedDb.isPersistent()).toBe(false);
    expect((await blockedDb.loadAll()).preferences.outputMode).toBe('chime');

    const failedOpenFactory = new FakeIndexedDbFactory();
    failedOpenFactory.failOpenWith = new DOMException('Quota exceeded', 'QuotaExceededError');
    const failedDb = new HootDb({ indexedDB: failedOpenFactory as unknown as IDBFactory });
    await failedDb.saveAlert(makeSampleAlert(5));
    expect(failedDb.isPersistent()).toBe(false);
    expect(await failedDb.loadAlerts()).toHaveLength(1);
  });

  it('clamps sensitivity offsets within contract range and exports metadata-only JSON', async () => {
    const factory = new FakeIndexedDbFactory();
    const db = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    await db.savePreferences({
      sensitivityOffsets: {
        knock: 0.99,
        doorbell: -0.99,
        alarm: Number.NaN,
        attention: 0.04,
        custom: 0,
      },
    });
    await db.saveCustomFingerprint(makeSampleFingerprint());
    await db.saveAlert(makeSampleAlert(1));

    const loaded = await db.loadAll();
    expect(loaded.preferences.sensitivityOffsets.knock).toBe(0.2);
    expect(loaded.preferences.sensitivityOffsets.doorbell).toBe(-0.2);
    expect(loaded.preferences.sensitivityOffsets.emergency_siren).toBe(0);

    const exported = JSON.parse(await db.exportMetadataJson()) as Record<string, unknown>;
    expect(exported.note).toMatch(/no raw audio/i);
    expect(exported.customFingerprint).toBeTruthy();
    expect(Array.isArray(exported.recentAlerts)).toBe(true);
    db.close();
  });

  it('resets returning users from older catalogs to the clean 4-on / 3-off defaults, keeping custom sounds, theme accent and own profiles', async () => {
    const factory = new FakeIndexedDbFactory();
    const seed = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    await seed.savePreferences({ accentColor: 'sage' });
    await seed.saveCustomFingerprint(makeSampleFingerprint());
    seed.close();

    const store = factory.databases.get(HOOT_DB_NAME)!.stores.get('preferences')!.data;
    const saved = store.get('current') as Record<string, unknown>;
    store.set('current', {
      ...saved,
      catalogVersion: undefined,
      enabledTriggers: {
        smoke_fire: true,
        dog_bark: true,
        knock: true,
        phone_ring: true,
        clap_snap: false,
        'custom:fp-mug-1': false,
      },
      sensitivityOffsets: { knock: -0.2, 'custom:fp-mug-1': 0.08 },
      profiles: [
        { id: 'everyday', name: 'Everyday', icon: 'sun', builtIn: true, presetId: 'quiet', enabledTriggers: { knock: true }, delivery: {} },
        { id: 'mine', name: 'Study', icon: 'spark', presetId: 'quiet', enabledTriggers: { smoke_fire: true }, delivery: {} },
      ],
    });

    const db = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    const loaded = await db.loadAll();
    const triggers = loaded.preferences.enabledTriggers;
    expect(triggers.emergency_siren).toBe(true);
    expect(triggers.doorbell).toBe(true);
    expect(triggers.alarm_beep).toBe(true);
    expect(triggers.clap_snap).toBe(true);
    expect(triggers.phone_ring).toBe(false);
    expect(triggers.buzzer).toBe(false);
    expect(triggers.knock).toBe(false);
    expect(triggers).not.toHaveProperty('smoke_fire');
    expect(triggers).not.toHaveProperty('dog_bark');
    expect(triggers['custom:fp-mug-1']).toBe(false);
    expect(loaded.preferences.sensitivityOffsets.knock).toBe(0);
    expect(loaded.preferences.sensitivityOffsets['custom:fp-mug-1']).toBe(0.08);
    expect(loaded.preferences.accentColor).toBe('sage');
    expect(loaded.customFingerprints).toHaveLength(1);
    expect(loaded.preferences.profiles.find((p) => p.id === 'everyday')?.enabledTriggers.knock).toBe(false);
    expect(loaded.preferences.profiles.find((p) => p.id === 'mine')?.enabledTriggers.emergency_siren).toBe(true);

    await db.savePreferences({ presetId: 'fan_ac' });
    const reopened = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    await reopened.savePreferences({ enabledTriggers: { knock: true } });
    const third = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    expect((await third.loadAll()).preferences.enabledTriggers.knock).toBe(true);
    db.close();
    reopened.close();
    third.close();
  });

  it('serializes concurrent partial preference patches without losing updates', async () => {
    const factory = new FakeIndexedDbFactory();
    const db = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    await Promise.all([
      db.savePreferences({ presetId: 'noisy_cafe' }),
      db.savePreferences({ outputMode: 'chime' }),
      db.savePreferences({ enabledTriggers: { knock: false, attention: true } }),
      db.savePreferences({ sensitivityOffsets: { doorbell: 0.08 } }),
    ]);

    const loaded = await db.loadPreferences();
    expect(loaded.presetId).toBe('noisy_cafe');
    expect(loaded.outputMode).toBe('chime');
    expect(loaded.enabledTriggers.knock).toBe(false);
    expect(loaded.enabledTriggers.clap_snap).toBe(true);
    expect(loaded.enabledTriggers.doorbell).toBe(true);
    expect(loaded.sensitivityOffsets.doorbell).toBe(0.08);
    expect(loaded.sensitivityOffsets.knock).toBe(0);
    expect(loaded.cloudSyncConsent).toBe(false);

    await db.savePreferences({ cloudSyncConsent: true });
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(true);
    await db.savePreferences({ cloudSyncConsent: false });
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(false);
    db.close();
  });

  it('persists v2 customization, multi-custom fingerprints, deleteLocalAlert, and calibrated baseline anchors', async () => {
    const factory = new FakeIndexedDbFactory();
    const db1 = new HootDb({ indexedDB: factory as unknown as IDBFactory });

    const baseline = createDefaultBaseline(-58);
    baseline.calibratedFloorRmsDb = -58;
    baseline.calibratedBandFloorDb = new Float32Array(DSP_BAND_COUNT).fill(-64);

    await db1.savePreferences({
      baseline,
      delivery: { chimeEnabled: true, chimeStyle: 'bell', chimeVolume: 0.85, vibratePattern: 'urgent' },
      accentColor: 'indigo',
      historyLimit: 500,
      ignoredYamnetClasses: ['Typing', 'Music'],
      addedLibrarySounds: ['steam_whistle'],
      relayPreferences: { deviceName: 'Office Mac', role: 'receiver', muteLocalWhileRelaying: true },
    });

    const fp1 = makeSampleFingerprint({ id: 'fp-1', label: 'Kettle' });
    const fp2 = makeSampleFingerprint({ id: 'fp-2', label: 'Intercom' });
    await db1.saveCustomFingerprints([fp1, fp2]);

    await db1.saveAlert(makeSampleAlert(1));
    await db1.saveAlert(makeSampleAlert(2));
    await db1.deleteLocalAlert('alert-1');
    db1.close();

    const db2 = new HootDb({ indexedDB: factory as unknown as IDBFactory });
    const loaded = await db2.loadAll();
    expect(loaded.preferences.delivery.chimeStyle).toBe('bell');
    expect(loaded.preferences.accentColor).toBe('indigo');
    expect(loaded.preferences.historyLimit).toBe(500);
    expect(loaded.preferences.ignoredYamnetClasses).toEqual(['Typing', 'Music']);
    expect(loaded.preferences.addedLibrarySounds).toEqual(['steam_whistle']);
    expect(loaded.preferences.relayPreferences.deviceName).toBe('Office Mac');
    expect(loaded.preferences.baseline.calibratedFloorRmsDb).toBe(-58);
    expect(loaded.preferences.baseline.calibratedBandFloorDb?.[0]).toBe(-64);
    expect(loaded.customFingerprints.map((f) => f.id)).toEqual(['fp-1', 'fp-2']);
    expect(loaded.recentAlerts.map((a) => a.id)).toEqual(['alert-2']);

    await db2.deleteCustomFingerprint('fp-1');
    expect((await db2.loadCustomFingerprints()).map((f) => f.id)).toEqual(['fp-2']);
    db2.close();
  });
});
