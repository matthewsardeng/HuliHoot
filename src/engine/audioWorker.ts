import {
  AudioEngineCore,
  type WorkerInboundMessage,
  type WorkerOutboundMessage,
} from './audioPipeline';

interface WorkerScopeLike {
  postMessage(message: WorkerOutboundMessage, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerInboundMessage>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

const core = new AudioEngineCore({
  onTelemetry(payload) {
    workerScope.postMessage({ type: 'telemetry', ...payload });
  },
  onCalibrationProgress(progress) {
    workerScope.postMessage({ type: 'calibrationProgress', progress });
  },
  onCalibrationComplete(baseline) {
    workerScope.postMessage({ type: 'calibrationComplete', baseline });
  },
  onTeachProgress(progress) {
    workerScope.postMessage({ type: 'teachProgress', progress });
  },
  onTeachComplete(fingerprint) {
    workerScope.postMessage({ type: 'teachComplete', fingerprint });
  },
  onMicCheckProgress(progress) {
    workerScope.postMessage({ type: 'micCheckProgress', progress });
  },
  onMicCheckComplete(clip) {
    workerScope.postMessage({ type: 'micCheckComplete', clip });
  },
});

workerScope.onmessage = (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      void core
        .init({
          config: msg.config,
          baseline: msg.baseline,
          customFingerprint: msg.customFingerprint,
          customFingerprints: msg.customFingerprints,
        })
        .then((info) => {
          workerScope.postMessage({ type: 'initResult', requestId: msg.requestId, ok: true, info });
        })
        .catch((err: unknown) => {
          workerScope.postMessage({
            type: 'initResult',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      break;
    case 'pcm':
      core.processPcm(msg.samples, msg.sampleRate, msg.timestampMs);
      break;
    case 'resetSession':
      core.resetSession();
      break;
    case 'startCalibration':
      core.startCalibration(msg.durationMs);
      break;
    case 'cancelCalibration':
      core.cancelCalibration();
      break;
    case 'startTeach':
      core.startTeach(msg.label, msg.durationMs, msg.icon);
      break;
    case 'cancelTeach':
      core.cancelTeach();
      break;
    case 'startMicCheck':
      core.startMicCheck(msg.durationMs);
      break;
    case 'cancelMicCheck':
      core.cancelMicCheck();
      break;
    case 'clearCustomSound':
      core.clearCustomSound();
      break;
    case 'removeCustomSound':
      core.removeCustomSound(msg.id);
      break;
    case 'setCustomFingerprint':
      core.setCustomFingerprint(msg.fingerprint);
      break;
    case 'setCustomFingerprints':
      core.setCustomFingerprints(msg.fingerprints);
      break;
    case 'setAddedLibrarySounds':
      core.setAddedLibrarySounds(msg.ids);
      break;
    case 'setIgnoredYamnetClasses':
      core.setIgnoredYamnetClasses(msg.classes);
      break;
    case 'setCooldownMs':
      core.setCooldownMs(msg.cooldownMs);
      break;
    case 'setBaseline':
      core.setBaseline(msg.baseline);
      break;
    case 'setPreset':
      core.setPreset(msg.presetId);
      break;
    case 'setTriggerEnabled':
      core.setTriggerEnabled(msg.triggerId, msg.enabled);
      break;
    case 'setSensitivityOffset':
      core.setSensitivityOffset(msg.triggerId, msg.offset);
      break;
    case 'resetSensitivity':
      core.resetSensitivity(msg.triggerId);
      break;
    case 'activateSelfMute':
      core.activateSelfMute(msg.nowMs, msg.durationMs);
      break;
    case 'runSelfTest':
      try {
        const summary = core.runSelfTest();
        workerScope.postMessage({
          type: 'selfTestResult',
          requestId: msg.requestId,
          ok: true,
          summary,
        });
      } catch (err) {
        workerScope.postMessage({
          type: 'selfTestResult',
          requestId: msg.requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    case 'evaluateClip':
      try {
        const result = core.evaluateClip({
          id: msg.id,
          label: msg.label,
          pcm: msg.pcm,
          sampleRate: msg.sampleRate,
          enableAttention: msg.enableAttention,
        });
        workerScope.postMessage({
          type: 'evaluateClipResult',
          requestId: msg.requestId,
          ok: true,
          result,
        });
      } catch (err) {
        workerScope.postMessage({
          type: 'evaluateClipResult',
          requestId: msg.requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    case 'dispose':
      core.dispose();
      break;
  }
};
