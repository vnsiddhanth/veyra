/**
 * Maps app URLs to files of the built website, the way the website's host does:
 * exact file, then `<path>.html` (one static page per route), then index.html for client-side routes.
 */
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** The website's `/*` response headers (isolation, CSP, …) from its own `_headers`, so the two cannot drift apart. */
export function parseSiteHeaders(text) {
  const headers = {};
  let inAll = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inAll = line.trim() === '/*';
    else if (inAll && line.includes(':')) {
      const i = line.indexOf(':');
      headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return headers;
}

/** Candidate files for a URL path, or null if it points outside the site. */
export function candidates(root, pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (path.includes('\0')) return null;
  const file = normalize(join(root, path));
  if (file !== normalize(root) && !file.startsWith(normalize(root) + sep) && file !== normalize(root) + sep) return null;
  if (path === '/' || path === '') return [join(root, 'index.html')];
  // A missing asset is an error, not a page.
  if (extname(file)) return [file];
  return [`${file}.html`, join(root, 'index.html')];
}

export async function respond(root, headers, pathname) {
  for (const file of candidates(root, pathname) ?? []) {
    try {
      const body = await readFile(file);
      return new Response(body, { headers: { ...headers, 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' } });
    } catch {
      /* try the next candidate */
    }
  }
  return new Response('Not found', { status: 404, headers: { ...headers, 'Content-Type': 'text/plain' } });
}
