/// <reference types="vite-plugin-pwa/react" />
import { useRegisterSW } from 'virtual:pwa-register/react';

/**
 * Service-worker lifecycle UI. With `registerType: 'prompt'` a new version
 * installs in the background but only takes over when the user taps Reload:
 * the new worker activates and every open tab reloads onto it at once, so the
 * page, its bundled AudioWorklet and the samples always come from one version.
 */
export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(error) {
      console.warn('Service worker registration failed; the app still works online.', error);
    },
  });

  if (!needRefresh && !offlineReady) return null;
  return (
    <div className="toast" role="status" data-testid="sw-toast">
      {needRefresh ? (
        <>
          <span>A new version is available.</span>
          <button className="button primary" onClick={() => void updateServiceWorker(true)}>
            Reload
          </button>
          <button className="button" onClick={() => setNeedRefresh(false)}>
            Later
          </button>
        </>
      ) : (
        <>
          <span>Ready to work offline.</span>
          <button className="button" onClick={() => setOfflineReady(false)}>
            OK
          </button>
        </>
      )}
    </div>
  );
}
