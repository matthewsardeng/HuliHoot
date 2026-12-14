import { useEffect, useRef, useState } from 'react';
import { ModelBench } from './bench/ModelBench';
import type { HootController } from './contracts/hootContract';
import {
  ControllerLifecycleGuard,
  createAppController,
  isMockSearch,
} from './engine/appController';
import { HootShell } from './ui/HootShell';

function getWindowSearch(): string {
  return typeof window !== 'undefined' ? window.location.search : '';
}

export function App() {
  const search = getWindowSearch();
  const benchMode = new URLSearchParams(search).get('bench') === '1';
  const mockMode = isMockSearch(search);

  const lifecycleRef = useRef<ControllerLifecycleGuard | null>(null);
  if (lifecycleRef.current === null) {
    lifecycleRef.current = new ControllerLifecycleGuard();
  }

  const [controller, setController] = useState<HootController>(() =>
    createAppController(mockMode ? '?mock=1' : ''),
  );
  const controllerRef = useRef<HootController>(controller);
  controllerRef.current = controller;

  useEffect(() => {
    if (benchMode) return;
    const guard = lifecycleRef.current!;
    const { controller: active, recreated } = guard.ensureActive(controllerRef.current, () =>
      createAppController(mockMode ? '?mock=1' : ''),
    );
    if (recreated) {
      controllerRef.current = active;
      setController(active);
    }

    return () => {
      guard.dispose(active);
    };
  }, [mockMode, benchMode]);

  if (benchMode) {
    return <ModelBench />;
  }

  return <HootShell controller={controller} />;
}

export default App;
