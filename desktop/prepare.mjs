/** Copies the built website and the app icon into this folder for packaging. */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', 'dist');
if (!existsSync(join(dist, '_headers'))) {
  console.error('Build the website first: run "npm run build" in the repository root.');
  process.exit(1);
}
const site = join(here, 'site');
rmSync(site, { recursive: true, force: true });
// Source maps and the web app's service worker have no use inside the desktop app.
cpSync(dist, site, { recursive: true, filter: (src) => !src.endsWith('.map') && !/[\\/]sw\.js$/.test(src) });
mkdirSync(join(here, 'build'), { recursive: true });
cpSync(join(here, '..', 'public', 'icons', 'icon-512.png'), join(here, 'build', 'icon.png'));
console.log('desktop/site is ready.');
