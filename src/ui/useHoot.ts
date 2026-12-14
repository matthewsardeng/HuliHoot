import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { HootController, HootSnapshot, TelemetrySnapshot } from '../contracts';

export function useHootSnapshot(controller: HootController): HootSnapshot {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes only to high-frequency telemetry (85ms meter / live YAMNet ticks).
 * Used ONLY by ListenInstrument's level meter and LiveHearingPill.
 */
export function useHootTelemetry(controller: HootController): TelemetrySnapshot {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const getSnapshot = useCallback(() => controller.getSnapshot().telemetry, [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function sameNonTelemetryState(a: HootSnapshot, b: HootSnapshot): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof HootSnapshot>;
  for (const key of keys) {
    if (key === 'telemetry') continue;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Subscribes to HootSnapshot while ignoring volatile telemetry ticks
 * (rmsDb, levelNormalized, snrDb, topCategories, etc.) so open Sheets
 * and the main shell NEVER re-render at 12fps while listening.
 */
export function useHootState(controller: HootController): HootSnapshot {
  const cachedRef = useRef<HootSnapshot | null>(null);

  const subscribe = useCallback(
    (listener: () => void) =>
      controller.subscribe(() => {
        const next = controller.getSnapshot();
        const prev = cachedRef.current;
        if (prev && sameNonTelemetryState(prev, next)) {
          return;
        }
        cachedRef.current = next;
        listener();
      }),
    [controller],
  );

  const getSnapshot = useCallback(() => {
    const current = controller.getSnapshot();
    const prev = cachedRef.current;
    if (prev && sameNonTelemetryState(prev, current)) {
      return prev;
    }
    cachedRef.current = current;
    return current;
  }, [controller]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
