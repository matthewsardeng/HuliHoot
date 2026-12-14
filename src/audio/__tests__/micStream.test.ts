import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicStreamManager, type MicError } from '../micStream';

interface ListenerMap {
  [event: string]: Set<() => void>;
}

function createMockAudioHarness() {
  const ctxListeners: ListenerMap = {};
  const docListeners: ListenerMap = {};
  const mediaDeviceListeners: ListenerMap = {};
  const trackListeners: ListenerMap = {};

  let ctxState: AudioContextState = 'running';
  let visibilityState: DocumentVisibilityState = 'visible';

  const resume = vi.fn(async () => {
    ctxState = 'running';
  });
  const close = vi.fn(async () => {
    ctxState = 'closed';
  });
  const addCtxListener = vi.fn((type: string, listener: () => void) => {
    (ctxListeners[type] ??= new Set()).add(listener);
  });
  const removeCtxListener = vi.fn((type: string, listener: () => void) => {
    ctxListeners[type]?.delete(listener);
  });

  const addDocListener = vi.fn((type: string, listener: () => void) => {
    (docListeners[type] ??= new Set()).add(listener);
  });
  const removeDocListener = vi.fn((type: string, listener: () => void) => {
    docListeners[type]?.delete(listener);
  });

  const stopTrack = vi.fn();
  const fakeTrack = {
    label: 'Test Mic',
    stop: stopTrack,
    addEventListener: vi.fn((type: string, listener: () => void) => {
      (trackListeners[type] ??= new Set()).add(listener);
    }),
  };

  const fakeStream = {
    getAudioTracks: () => [fakeTrack],
    getTracks: () => [fakeTrack],
  };

  const sourceNode = { connect: vi.fn(), disconnect: vi.fn() };
  const scriptNode = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null,
  };
  const silentGain = {
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  class MockAudioContext {
    sampleRate = 16000;
    destination = {};
    get state(): AudioContextState {
      return ctxState;
    }
    resume = resume;
    close = close;
    addEventListener = addCtxListener;
    removeEventListener = removeCtxListener;
    createMediaStreamSource = vi.fn(() => sourceNode);
    createScriptProcessor = vi.fn(() => scriptNode);
    createGain = vi.fn(() => silentGain);
  }

  const getUserMedia = vi.fn(async () => fakeStream);
  const mockNavigator = {
    mediaDevices: {
      getUserMedia,
      addEventListener: vi.fn((type: string, listener: () => void) => {
        (mediaDeviceListeners[type] ??= new Set()).add(listener);
      }),
      removeEventListener: vi.fn((type: string, listener: () => void) => {
        mediaDeviceListeners[type]?.delete(listener);
      }),
    },
  };

  const mockDocument = {
    get visibilityState(): DocumentVisibilityState {
      return visibilityState;
    },
    addEventListener: addDocListener,
    removeEventListener: removeDocListener,
  };

  vi.stubGlobal('AudioContext', MockAudioContext);
  vi.stubGlobal('navigator', mockNavigator);
  vi.stubGlobal('document', mockDocument);

  return {
    resume,
    close,
    getUserMedia,
    addCtxListener,
    removeCtxListener,
    addDocListener,
    removeDocListener,
    setAudioCtxState(next: AudioContextState) {
      ctxState = next;
    },
    setVisibilityState(next: DocumentVisibilityState) {
      visibilityState = next;
    },
    dispatchAudioCtxStateChange() {
      for (const listener of [...(ctxListeners.statechange ?? [])]) {
        listener();
      }
    },
    dispatchVisibilityChange() {
      for (const listener of [...(docListeners.visibilitychange ?? [])]) {
        listener();
      }
    },
    activeCtxListenerCount: () => ctxListeners.statechange?.size ?? 0,
    activeDocListenerCount: () => docListeners.visibilitychange?.size ?? 0,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MicStreamManager', () => {
  it('resumes a suspended AudioContext on statechange and visibilitychange while armed', async () => {
    const harness = createMockAudioHarness();
    const manager = new MicStreamManager({ onPcmChunk: vi.fn() });

    await manager.arm();
    expect(harness.resume).not.toHaveBeenCalled();

    harness.setAudioCtxState('suspended');
    harness.dispatchAudioCtxStateChange();
    expect(harness.resume).toHaveBeenCalledTimes(1);

    harness.setAudioCtxState('suspended');
    harness.setVisibilityState('hidden');
    harness.dispatchVisibilityChange();
    expect(harness.resume).toHaveBeenCalledTimes(1);

    harness.setVisibilityState('visible');
    harness.dispatchVisibilityChange();
    expect(harness.resume).toHaveBeenCalledTimes(2);

    await manager.disarm();
  });

  it('detaches statechange and visibilitychange listeners on disarm and stops resuming', async () => {
    const harness = createMockAudioHarness();
    const manager = new MicStreamManager({ onPcmChunk: vi.fn() });

    await manager.arm();
    expect(harness.activeCtxListenerCount()).toBe(1);
    expect(harness.activeDocListenerCount()).toBe(1);

    const stateHandler = harness.addCtxListener.mock.calls.find(
      ([event]) => event === 'statechange',
    )?.[1];
    const visibilityHandler = harness.addDocListener.mock.calls.find(
      ([event]) => event === 'visibilitychange',
    )?.[1];

    await manager.disarm();

    expect(harness.removeCtxListener).toHaveBeenCalledWith('statechange', stateHandler);
    expect(harness.removeDocListener).toHaveBeenCalledWith('visibilitychange', visibilityHandler);
    expect(harness.activeCtxListenerCount()).toBe(0);
    expect(harness.activeDocListenerCount()).toBe(0);

    harness.setAudioCtxState('suspended');
    harness.setVisibilityState('visible');
    stateHandler?.();
    visibilityHandler?.();
    harness.dispatchAudioCtxStateChange();
    harness.dispatchVisibilityChange();
    expect(harness.resume).not.toHaveBeenCalled();
  });

  it('reports user-facing error messages without developer text for not_supported and permission_denied', async () => {
    vi.stubGlobal('navigator', {});
    const errors: MicError[] = [];
    const unsupportedManager = new MicStreamManager({
      onPcmChunk: vi.fn(),
      onError: (err) => errors.push(err),
    });

    await expect(unsupportedManager.arm()).rejects.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('not_supported');
    expect(errors[0].message).not.toContain('Vercel');
    expect(errors[0].message).not.toContain('below');

    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw deniedErr;
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const deniedManager = new MicStreamManager({
      onPcmChunk: vi.fn(),
      onError: (err) => errors.push(err),
    });

    await expect(deniedManager.arm()).rejects.toThrow('Permission denied');
    expect(errors).toHaveLength(2);
    expect(errors[1].code).toBe('permission_denied');
    expect(errors[1].message).not.toContain('Vercel');
    expect(errors[1].message).not.toContain('below');
  });
});
