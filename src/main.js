import { createApp } from 'vue';
import App from './App.vue';
import './styles/base.css';
import './styles/glass.css';
import { initSpotlight } from './lib/spotlight.js';
import { applyAppearance, loadAppearance } from '../js/appearance.js';

// The document shell resolves the system theme itself, so the bar colour is correct before the
// bundle runs. Once the stored preference is known, re-assert it: a user who picked dark on a
// light system would otherwise keep the light bar until the first appearance change.
applyAppearance(loadAppearance());

// Both registrations and CacheStorage are shared by all apps on the origin. Match this
// deployment's exact directory and worker, including on a GitHub Pages subpath.
if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !('__TAURI_INTERNALS__' in window)) {
  const scope = new URL('./', document.baseURI).href;
  const swUrl = new URL('sw.js', scope).href;
  if (import.meta.env.PROD) {
    navigator.serviceWorker.register(swUrl, { scope, updateViaCache: 'none' }).catch(() => {});
  } else {
    navigator.serviceWorker.getRegistration(scope).then(async registration => {
      if (registration?.scope === scope) {
        const workers = [registration.active, registration.waiting, registration.installing].filter(Boolean);
        if (workers.length && workers.every(worker => worker.scriptURL === swUrl)) await registration.unregister();
      }
      const prefix = `lime-workbench-${encodeURIComponent(scope)}-`;
      const keys = await caches.keys();
      await Promise.all(keys.filter(key => key.startsWith(prefix)).map(key => caches.delete(key)));
    }).catch(() => {});
  }
}

createApp(App).mount('#app');
initSpotlight();
