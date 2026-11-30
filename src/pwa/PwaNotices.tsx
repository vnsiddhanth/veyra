import { useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { applyUpdate, installApp, usePwa } from './pwa';

/** "New version ready" — the only notice the offline app shows. It never reloads on its own, so work in progress is safe. */
export function PwaNotices() {
  const { updateReady } = usePwa();
  const [later, setLater] = useState(false);
  if (!updateReady || later) return null;
  return (
    <div
      role="status"
      className="fixed z-50 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm shadow-lg"
      style={{ right: 'max(16px, env(safe-area-inset-right, 0px))', bottom: 'max(16px, env(safe-area-inset-bottom, 0px))' }}
    >
      <span>A new version of Veyra is ready. Reload when you’ve saved your work.</span>
      <Button size="sm" variant="primary" onClick={applyUpdate}>
        Reload
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setLater(true)}>
        Later
      </Button>
    </div>
  );
}

/** Footer control: install the app, or say it's installed and works offline. */
export function InstallLink() {
  const { canInstall, installed } = usePwa();
  if (installed) return <p className="text-xs text-muted">Installed · works offline</p>;
  if (!canInstall) return null;
  return (
    <button type="button" className="text-left text-sm text-muted hover:text-fg" onClick={() => void installApp()}>
      Install as an app (works offline)
    </button>
  );
}
