import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DebugCapturePage } from './components/DebugCapturePage';
import { runWorkletSmoke } from './audio/workletSmoke';
import './styles.css';

declare global {
  interface Window {
    __pitchTrainerSmoke?: typeof runWorkletSmoke;
  }
}
window.__pitchTrainerSmoke = runWorkletSmoke;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DebugCapturePage />
  </StrictMode>,
);
