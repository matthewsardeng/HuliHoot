import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { createPreviewController } from './devPreview';
import { HootShell } from './HootShell';

const controller = createPreviewController();
const params = new URLSearchParams(window.location.search);
if (params.has('alerts')) {
  (['knock', 'doorbell', 'alarm', 'attention'] as const).forEach((id) => controller.actions.triggerSimulatedAlert(id));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HootShell controller={controller} />
  </StrictMode>,
);
