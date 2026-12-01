/**
 * Builds the offline service worker (dist/sw.js) at build time.
 *
 * The worker keeps a copy of every page, script, worker, WASM file, font and image of this build, so
 * the installed app opens and processes files with no connection. It never caches user media: tools
 * read files from disk and write results to OPFS, so nothing personal passes through it.
 *
 * Strategy: pages are network-first (an online visit always gets the newest build and its security
 * headers) with the cached copy as the fallback; hashed assets under /assets/ are cache-first because
 * their names change whenever their content does. A new build installs alongside the old one and takes
 * over when the page reloads (the app shows "New version ready").
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Files never worth caching for offline use. */
const SKIP = /(\.map$|^_headers$|^_redirects$|^sw\.js$|^sitemap\.xml$|^robots\.txt$|^llms\.txt$)/;

/** Every file of the build that the offline app needs, as site paths. Pages use their pretty URL. */
export function precacheList(dist: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(relative(dist, p).split(sep).join('/'));
    }
  };
  walk(dist);
  return files
    .filter((f) => !SKIP.test(f))
    .map((f) => (f === 'index.html' ? '/' : f.endsWith('.html') ? `/${f.slice(0, -'.html'.length)}` : `/${f}`))
    .sort();
}

/** A version that changes whenever any cached file changes. */
export function buildVersion(dist: string, list: string[]): string {
  const h = createHash('sha256');
  for (const p of list) {
    const file = p === '/' ? 'index.html' : /\.[a-z0-9]+$/i.test(p) ? p.slice(1) : `${p.slice(1)}.html`;
    h.update(p);
    try {
      h.update(readFileSync(join(dist, file)));
    } catch {
      /* a pretty URL with no file: include only its name */
    }
  }
  return h.digest('hex').slice(0, 12);
}

export function serviceWorkerSource(version: string, files: string[]): string {
  return `// Generated at build time by src/pwa/service-worker.ts. Do not edit.
const VERSION = ${JSON.stringify(version)};
const CACHE = 'veyra-' + VERSION;
const FILES = ${JSON.stringify(files)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      // One by one, so a single missing file doesn't stop the rest being cached.
      await Promise.all(FILES.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)));
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('veyra-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
  if (event.data === 'version') event.source?.postMessage({ version: VERSION, files: FILES.length });
});

/** The cached page for a path: itself, else the closest cached parent page, else the home page (the app routes from there). */
async function cachedPage(cache, pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\\/$/, '') : pathname;
  let hit = await cache.match(path, { ignoreSearch: true });
  if (hit) return hit;
  const parts = path.split('/').filter(Boolean);
  while (parts.length) {
    parts.pop();
    hit = await cache.match('/' + parts.join('/'), { ignoreSearch: true });
    if (hit && parts.length) return hit;
  }
  return cache.match('/', { ignoreSearch: true });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const res = await fetch(req);
          // Keep the newest copy of known pages (same headers, same build) for the next offline visit.
          if (res.ok && !res.redirected && FILES.includes(url.pathname)) cache.put(url.pathname, res.clone());
          return res;
        } catch {
          return (await cachedPage(cache, url.pathname)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || FILES.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(url.pathname);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && url.pathname.startsWith('/assets/')) cache.put(url.pathname, res.clone());
        return res;
      })(),
    );
  }
});
`;
}
