/**
 * Installable, offline app: registers the service worker (production builds only) and tracks the two
 * things the UI offers — "Install Veyra" when the browser allows it, and "New version ready" when an
 * update has downloaded. A tiny store so any component can subscribe.
 */
import { useSyncExternalStore } from 'react';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface PwaState {
  /** The browser offered installation and the app isn't installed yet. */
  canInstall: boolean;
  /** Running as an installed app window. */
  installed: boolean;
  /** A newer build has been downloaded and is waiting for a reload. */
  updateReady: boolean;
  /** Every file of this build is stored on the device, so the app works offline. */
  offlineReady: boolean;
}

let state: PwaState = { canInstall: false, installed: false, updateReady: false, offlineReady: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<PwaState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
let deferred: InstallPromptEvent | null = null;
let waiting: ServiceWorker | null = null;

export function usePwa(): PwaState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
    () => state,
  );
}

/** Show the browser's own install dialog. */
export async function installApp(): Promise<boolean> {
  if (!deferred) return false;
  await deferred.prompt();
  const { outcome } = await deferred.userChoice;
  deferred = null;
  set({ canInstall: false, installed: outcome === 'accepted' || state.installed });
  return outcome === 'accepted';
}

/** Switch to the downloaded version and reload. */
export function applyUpdate(): void {
  if (!waiting) return window.location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage('skip-waiting');
}

export function startPwa(): void {
  if (typeof window === 'undefined') return;
  set({ installed: window.matchMedia?.('(display-mode: standalone)').matches ?? false });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    set({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    set({ canInstall: false, installed: true });
  });

  // Only production builds have a service worker; in development it would fight the dev server's reloads.
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || new URLSearchParams(location.search).has('no-sw')) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then(
      (reg) => {
        const track = (sw: ServiceWorker | null) => {
          if (!sw) return;
          const check = () => {
            if (sw.state !== 'installed') return;
            if (navigator.serviceWorker.controller) {
              waiting = sw;
              set({ updateReady: true });
            } else set({ offlineReady: true });
          };
          sw.addEventListener('statechange', check);
          check();
        };
        track(reg.waiting);
        reg.addEventListener('updatefound', () => track(reg.installing));
        if (reg.active && navigator.serviceWorker.controller) set({ offlineReady: true });
        // Look for a new build when the app comes back to the foreground.
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reg.update().catch(() => undefined));
      },
      () => undefined,
    );
  });
}
