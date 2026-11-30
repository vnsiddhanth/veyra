import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { DB_NAME, resetDbForTests } from '@/storage/idb';
import { StorageManager } from '@/components/StorageManager';
import { setPageMeta } from '@/utils/meta';
import { pageInfo } from '@/seo/site';
import { countingAllowed, setCounting } from '@/telemetry/count';

export default function PrivacyPage() {
  const [cleared, setCleared] = useState<string | null>(null);
  const [counting, setCountingState] = useState(() => countingAllowed());
  const browserSaysNo = (() => {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    return !!nav.globalPrivacyControl || nav.doNotTrack === '1';
  })();
  useEffect(() => {
    return setPageMeta(pageInfo('/privacy')!.title, pageInfo('/privacy')!.description);
  }, []);

  const clearAll = async () => {
    if (!window.confirm('Delete all projects, thumbnails and caches stored by this site in this browser? Your original media files on disk are not affected. This cannot be undone.')) return;
    try {
      resetDbForTests();
      await new Promise<void>((resolve, reject) => {
        const r = indexedDB.deleteDatabase(DB_NAME);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
        r.onblocked = () => reject(new Error('Close other tabs of this site and try again.'));
      });
      const root = await navigator.storage?.getDirectory?.();
      if (root) for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true });
      const keepCounting = countingAllowed();
      try {
        localStorage.clear();
      } catch {
        /* ignore */
      }
      // Clearing data must not quietly turn the export counter back on.
      setCounting(keepCounting);
      setCleared('All local data for this site has been deleted.');
    } catch (e) {
      setCleared(`Could not clear everything: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <article className="mx-auto max-w-2xl space-y-5 px-4 py-10 text-[15px] leading-relaxed text-muted">
      <h1 className="text-2xl font-semibold tracking-tight text-fg">Privacy</h1>
      <p>
        The short version: <strong className="text-fg">your media never leaves your device.</strong> This isn’t a promise about what we do with
        uploads. There are no uploads.
      </p>
      <h2 className="pt-2 text-lg font-semibold text-fg">How processing works</h2>
      <p>
        When you choose a file, your browser gives this page permission to read that file and nothing else. Reading, decoding, editing and
        encoding all happen in background threads in your browser, using its built-in media APIs (WebCodecs) and the open-source Mediabunny
        library. The result is written on your device.
      </p>
      <h2 className="pt-2 text-lg font-semibold text-fg">What is stored, and where</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Project files (edit decisions such as clip positions, text and effects) are kept in this browser’s IndexedDB.</li>
        <li>Small thumbnails are cached in IndexedDB.</li>
        <li>In Chrome and Edge, a permission handle to files you opened lets the editor reopen them after a reload, but only when you allow it.</li>
        <li>Panel sizes and similar interface preferences are kept in localStorage.</li>
      </ul>
      <p>All of this belongs to this site’s storage in your browser. We cannot see it.</p>
      <h2 className="pt-2 text-lg font-semibold text-fg">Storage on this device</h2>
      <StorageManager />
      <h2 className="pt-2 text-lg font-semibold text-fg">What we don’t do</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>No cookies, tracking pixels, advertising scripts or third-party fonts.</li>
        <li>No accounts, so no personal data to collect.</li>
        <li>
          We count visits with Cloudflare Web Analytics, which uses no cookies and does not identify you. It records page views, the page
          that linked here, and your browser and country. Never your files or what you edit.
        </li>
        <li>
          The production Content Security Policy only lets the page talk to this site, that visit counter, the export counter below and the
          two AI download sites, so your media cannot be sent anywhere else.
        </li>
      </ul>
      <h2 id="export-counter" className="pt-2 text-lg font-semibold text-fg">
        The export counter
      </h2>
      <p>
        To find tools that fail for people, each finished export sends one tiny message to this site: <strong className="text-fg">which tool</strong>{' '}
        (or the editor), <strong className="text-fg">whether it worked</strong>, and if it didn’t, the{' '}
        <strong className="text-fg">kind of error</strong> (for example “unsupported codec”). Our server adds 1 to that day’s total and keeps
        nothing else.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Never sent: your file, its name, size, length or format, what you edited, or anything typed on the page.</li>
        <li>Never stored: your IP address, browser, device, a cookie or any ID. Totals are per day, so there is no record of when you exported.</li>
        <li>It is off when your browser sends Global Privacy Control or Do Not Track, and you can switch it off here.</li>
      </ul>
      <div className="rounded-lg border border-line bg-surface p-4 text-sm">
        {browserSaysNo ? (
          <p className="text-fg">Your browser asks sites not to track you, so this browser never sends export counts.</p>
        ) : (
          <label className="flex items-start gap-3 text-fg">
            <input
              type="checkbox"
              className="mt-1 accent-[var(--c-accent)]"
              checked={counting}
              onChange={(e) => {
                setCounting(e.target.checked);
                setCountingState(e.target.checked);
              }}
            />
            <span>
              Count my exports anonymously
              <span className="block text-xs text-muted">{counting ? 'On. Turn it off and nothing is sent from this browser.' : 'Off. Nothing is sent from this browser.'}</span>
            </span>
          </label>
        )}
      </div>
      <h2 className="pt-2 text-lg font-semibold text-fg">On-device AI downloads</h2>
      <p>
        Automatic subtitles, transcripts in the editor and background removal in the image editor run an AI model inside your browser. The first
        time, the page says what it needs, how big it is and where it comes from, and downloads only after you press the button: the model from{' '}
        <strong className="text-fg">huggingface.co</strong> and the AI engine from <strong className="text-fg">cdn.jsdelivr.net</strong>. Those
        sites see an ordinary download request, like any web page loading a file. Both files are kept in this browser, so later runs need no
        connection. Your video, audio and images are never sent anywhere; the model comes to your file, not the other way round.
      </p>
      <div className="rounded-lg border border-line bg-surface p-4">
        <h2 className="text-base font-semibold text-fg">Delete local data</h2>
        <p className="mt-1 text-sm">Removes every project, thumbnail and cache this site stored in this browser.</p>
        <Button variant="danger" className="mt-3" onClick={() => void clearAll()}>
          Delete all local data
        </Button>
        {cleared && <p className="mt-2 text-sm text-fg">{cleared}</p>}
      </div>
    </article>
  );
}
