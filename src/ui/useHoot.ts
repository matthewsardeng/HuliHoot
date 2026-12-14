import { useCallback, useSyncExternalStore } from 'react';
import type { HootController, HootSnapshot } from '../contracts';

export function useHootSnapshot(controller: HootController): HootSnapshot {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
