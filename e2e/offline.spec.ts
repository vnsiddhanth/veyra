/**
 * Installable, offline app. Needs the production build (the service worker only exists there):
 *   npm run build && npx vite preview --port 4173 &  PW_BASE_URL=http://localhost:4173 npx playwright test e2e/offline.spec.ts
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixture, inspectInNode } from './helpers';

test.skip(!process.env.PW_BASE_URL, 'needs the production build (set PW_BASE_URL)');
test.describe.configure({ timeout: 180_000 });

async function waitForOfflineCopy(page: import('@playwright/test').Page) {
  await page.goto('/');
  // Installed and controlling the page, with every file of the build cached.
  const info = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    const files = await new Promise<{ version: string; files: number }>((resolve) => {
      navigator.serviceWorker.addEventListener('message', (e) => resolve(e.data), { once: true });
      reg.active!.postMessage('version');
    });
    const cache = await caches.open(`veyra-${files.version}`);
    return { ...files, cached: (await cache.keys()).length };
  });
  expect(info.cached, 'every listed file is cached').toBe(info.files);
  return info;
}

test('manifest and icons make the app installable', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel=manifest]').getAttribute('href');
  const manifest = await (await request.get(href!)).json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toMatch(/^\//);
  for (const icon of manifest.icons) {
    const res = await request.get(icon.src);
    expect(res.ok(), icon.src).toBe(true);
  }
  expect(manifest.icons.some((i: { sizes: string; purpose: string }) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
});

test('offline: pages open, cross-origin isolation holds, and a video tool still produces a verified file', async ({ page, context }) => {
  await waitForOfflineCopy(page);
  await context.setOffline(true);

  // A page never visited online opens from the cache.
  await page.goto('/tools/compress-video');
  await expect(page.getByRole('heading', { level: 1, name: /Compress video/i })).toBeVisible();
  // Workers need the isolation headers; the cached page must still carry them.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(fixture('counter-720p30-5s.mp4'));
  await page.locator('[data-run]').click();
  await expect(page.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 120_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).first().click()]);
  const m = await inspectInNode((await dl.path())!);
  expect(m.duration).toBeCloseTo(5, 0);
  expect(readFileSync((await dl.path())!).length).toBeGreaterThan(1000);
});

test('offline: an unknown address opens the app instead of a browser error', async ({ page, context }) => {
  await waitForOfflineCopy(page);
  await context.setOffline(true);
  await page.goto('/editor/some-project-id');
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.getByText(/Your projects|project/i).first()).toBeVisible();
});

test('a new build is noticed and offered as a reload, never applied on its own', async ({ page }) => {
  await waitForOfflineCopy(page);
  // Simulate a deploy: register the same worker under a changed URL so the browser installs a second version.
  const offered = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.register('/sw.js?next=1');
    await new Promise<void>((resolve) => {
      const check = () => (reg.waiting ? resolve() : setTimeout(check, 100));
      check();
    });
    return !!reg.waiting && !!navigator.serviceWorker.controller;
  });
  expect(offered).toBe(true);
});
