export type MicErrorCode =
  | 'permission_denied'
  | 'no_device'
  | 'not_supported'
  | 'stream_error';

export interface MicError {
  code: MicErrorCode;
  message: string;
}

export interface MicStreamCallbacks {
  onPcmChunk: (samples: Float32Array, sampleRate: number, timestampMs: number) => void;
  onStatusChange?: (status: 'idle' | 'arming' | 'armed' | 'recovering' | 'error') => void;
  onDeviceChange?: (deviceLabel: string) => void;
  onError?: (error: MicError) => void;
}

const WORKLET_PROCESSOR_CODE = `
class HootPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(1024);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    for (let i = 0; i < channel.length; i++) {
      this._buffer[this._offset++] = channel[i];
      if (this._offset >= this._buffer.length) {
        const copy = new Float32Array(this._buffer);
        this.port.postMessage(copy, [copy.buffer]);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('hoot-pcm-capture', HootPcmCaptureProcessor);
`;

function classifyMicError(err: unknown): MicError {
  const domErr = err as { name?: string; message?: string };
  const name = domErr?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      code: 'permission_denied',
      message:
        'Microphone permission denied. Allow mic access in browser site settings, then try again.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'no_device',
      message: 'No microphone detected on this device. Connect a microphone and try again.',
    };
  }
  return {
    code: 'stream_error',
    message: domErr?.message || 'Unable to start microphone stream.',
  };
}

/**
 * Manages raw microphone acquisition with a real hardware kill-switch
 * (`track.stop()` on every MediaStreamTrack) and automatic `devicechange`
 * recovery when headphones or USB mics are plugged/unplugged.
 */
export class MicStreamManager {
  private callbacks: MicStreamCallbacks;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private workletBlobUrl: string | null = null;
  private audioCtxStateHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;
  private visibilityBound = false;
  private armed = false;
  private recovering = false;
  private sessionId = 0;
  private activeDeviceLabel = '';

  constructor(callbacks: MicStreamCallbacks) {
    this.callbacks = callbacks;
  }

  isArmed(): boolean {
    return this.armed;
  }

  getActiveDeviceLabel(): string {
    return this.activeDeviceLabel;
  }

  getSampleRate(): number {
    return this.audioCtx?.sampleRate ?? 16000;
  }

  private handleDeviceChange = (): void => {
    if (!this.armed || this.recovering) return;
    const expectedSession = this.sessionId;
    this.recovering = true;
    this.callbacks.onStatusChange?.('recovering');

    void (async () => {
      try {
        await this.teardownAudioGraph();
        if (this.sessionId !== expectedSession) return;
        await this.openRawStream(expectedSession);
        if (this.sessionId === expectedSession && this.armed) {
          this.callbacks.onStatusChange?.('armed');
        }
      } catch (err) {
        if (this.sessionId !== expectedSession) return;
        this.armed = false;
        this.callbacks.onStatusChange?.('error');
        this.callbacks.onError?.(classifyMicError(err));
      } finally {
        if (this.sessionId === expectedSession) {
          this.recovering = false;
        }
      }
    })();
  };

  async arm(): Promise<void> {
    if (this.armed) return;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      const err: MicError = {
        code: 'not_supported',
        message: 'Microphone capture requires HTTPS (or localhost) in a modern browser.',
      };
      this.callbacks.onStatusChange?.('error');
      this.callbacks.onError?.(err);
      throw new Error(err.message);
    }

    const expectedSession = ++this.sessionId;
    this.callbacks.onStatusChange?.('arming');
    try {
      await this.openRawStream(expectedSession);
      if (this.sessionId !== expectedSession) {
        await this.teardownAudioGraph();
        return;
      }
      this.armed = true;
      navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChange);
      this.callbacks.onStatusChange?.('armed');
    } catch (err) {
      await this.teardownAudioGraph();
      if (this.sessionId !== expectedSession) return;
      this.armed = false;
      const micErr = classifyMicError(err);
      this.callbacks.onStatusChange?.('error');
      this.callbacks.onError?.(micErr);
      throw err;
    }
  }

  /**
   * Real hardware kill-switch: stops every MediaStreamTrack so the OS
   * microphone indicator light turns completely off and closes AudioContext.
   */
  async disarm(): Promise<void> {
    this.sessionId += 1;
    this.armed = false;
    this.recovering = false;
    if (navigator.mediaDevices) {
      navigator.mediaDevices.removeEventListener('devicechange', this.handleDeviceChange);
    }
    await this.teardownAudioGraph();
    this.activeDeviceLabel = '';
    this.callbacks.onStatusChange?.('idle');
  }

  private async openRawStream(expectedSession: number): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    });

    if (this.sessionId !== expectedSession) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    const track = stream.getAudioTracks()[0];
    this.activeDeviceLabel = track?.label || 'Default Microphone';
    this.callbacks.onDeviceChange?.(this.activeDeviceLabel);

    if (track) {
      track.addEventListener('ended', () => {
        if (this.armed && this.sessionId === expectedSession) {
          this.handleDeviceChange();
        }
      });
    }

    const audioCtx = new AudioContext();
    this.stream = stream;
    this.audioCtx = audioCtx;

    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    if (this.sessionId !== expectedSession) {
      await this.teardownAudioGraph();
      return;
    }

    const resumeIfSuspended = () => {
      if (
        this.armed &&
        this.sessionId === expectedSession &&
        this.audioCtx === audioCtx &&
        audioCtx.state !== 'running' &&
        audioCtx.state !== 'closed'
      ) {
        void audioCtx.resume().catch(() => undefined);
      }
    };

    if (typeof audioCtx.addEventListener === 'function') {
      this.audioCtxStateHandler = resumeIfSuspended;
      audioCtx.addEventListener('statechange', resumeIfSuspended);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          resumeIfSuspended();
        }
      };
      this.visibilityHandler = onVisibilityChange;
      document.addEventListener('visibilitychange', onVisibilityChange);
      this.visibilityBound = true;
    }

    const sourceNode = audioCtx.createMediaStreamSource(stream);
    this.sourceNode = sourceNode;

    // Prefer AudioWorklet (off-main-thread ring buffering) with clean ScriptProcessor fallback
    if (audioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        this.workletBlobUrl = blobUrl;
        await audioCtx.audioWorklet.addModule(blobUrl);

        if (this.sessionId !== expectedSession) {
          await this.teardownAudioGraph();
          return;
        }

        const workletNode = new AudioWorkletNode(audioCtx, 'hoot-pcm-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (!this.armed || this.sessionId !== expectedSession) return;
          this.callbacks.onPcmChunk(event.data, audioCtx.sampleRate, performance.now());
        };
        sourceNode.connect(workletNode);
        this.workletNode = workletNode;
        return;
      } catch {
        if (this.sessionId !== expectedSession) {
          await this.teardownAudioGraph();
          return;
        }
        // Fallback below if CSP or mobile WebView blocks blob worklet URL
      }
    }

    const scriptNode = audioCtx.createScriptProcessor(1024, 1, 1);
    scriptNode.onaudioprocess = (event) => {
      if (!this.armed || this.sessionId !== expectedSession) return;
      const input = event.inputBuffer.getChannelData(0);
      this.callbacks.onPcmChunk(new Float32Array(input), audioCtx.sampleRate, performance.now());
    };
    // Connect through silent gain so scriptNode stays active without echoing mic audio
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    sourceNode.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);
    this.scriptNode = scriptNode;
    this.silentGain = silentGain;
  }

  private async teardownAudioGraph(): Promise<void> {
    if (this.visibilityBound && this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.visibilityHandler = null;
    this.visibilityBound = false;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      this.scriptNode.disconnect();
      this.scriptNode = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      if (
        this.audioCtxStateHandler &&
        typeof this.audioCtx.removeEventListener === 'function'
      ) {
        this.audioCtx.removeEventListener('statechange', this.audioCtxStateHandler);
      }
      this.audioCtxStateHandler = null;
      try {
        await this.audioCtx.close();
      } catch {
        // Ignore already-closed AudioContext
      }
      this.audioCtx = null;
    } else {
      this.audioCtxStateHandler = null;
    }
  }
}
