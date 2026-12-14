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

function DiagnosticsGate() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const details = hostRef.current?.closest('details');
    if (!details) return;

    const syncOpen = () => {
      setOpen(details.open);
    };

    syncOpen();
    details.addEventListener('toggle', syncOpen);
    return () => {
      details.removeEventListener('toggle', syncOpen);
    };
  }, []);

  return <div ref={hostRef}>{open ? <ModelBench /> : null}</div>;
}

export function App() {
  const mockMode = isMockSearch(getWindowSearch());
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
  }, [mockMode]);

  return <HootShell controller={controller} diagnosticsNode={<DiagnosticsGate />} />;
}

export default App;
