// Render the app icons (PNG) from public/favicon.svg with Playwright's Chromium.
// Run after changing the logo: node scripts/make-icons.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const svg = readFileSync('public/favicon.svg', 'utf8');
const out = 'public/icons';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const page = await browser.newPage();
// "any": the hexagon on a transparent background. "maskable": on a full square with the logo inside the
// 80% safe zone, so launchers can crop it to circles or squircles without cutting the hexagon.
const variants = [
  { name: 'icon-192.png', size: 192, pad: 0, bg: 'transparent' },
  { name: 'icon-512.png', size: 512, pad: 0, bg: 'transparent' },
  { name: 'maskable-512.png', size: 512, pad: 0.16, bg: '#0b1026' },
  { name: 'apple-touch-icon.png', size: 180, pad: 0.1, bg: '#0b1026' },
];
for (const v of variants) {
  const inner = Math.round(v.size * (1 - 2 * v.pad));
  await page.setViewportSize({ width: v.size, height: v.size });
  await page.setContent(
    `<body style="margin:0;background:${v.bg};width:${v.size}px;height:${v.size}px;display:grid;place-items:center">` +
      svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `) +
      '</body>',
  );
  writeFileSync(`${out}/${v.name}`, await page.screenshot({ omitBackground: v.bg === 'transparent' }));
  console.log(`made ${out}/${v.name}`);
}
await browser.close();
