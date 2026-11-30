/**
 * Batch tools: many files in, every output checked independently in Node — container, size, duration,
 * real image format — plus failure isolation (a bad file doesn't stop the rest), name clashes and the ZIP.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readStoredZip } from '../src/media-engine/encode/zip';
import { fixture, inspectInNode } from './helpers';

test.describe.configure({ timeout: 300_000 });

async function downloads(page: Page): Promise<{ name: string; path: string }[]> {
  const links = page.getByRole('list', { name: 'Files in this batch' }).getByRole('link', { name: 'Download' });
  const out: { name: string; path: string }[] = [];
  for (let i = 0; i < (await links.count()); i++) {
    const [dl] = await Promise.all([page.waitForEvent('download'), links.nth(i).click()]);
    out.push({ name: dl.suggestedFilename(), path: (await dl.path())! });
  }
  return out;
}

const rows = (page: Page) => page.getByRole('list', { name: 'Files in this batch' }).getByRole('listitem');

test('batch video: three files compressed to 480p MP4, a fake file fails alone, all bundled in a ZIP', async ({ page }) => {
  await page.goto('/tools/batch-video');
  await page.getByRole('button', { name: 'Choose files' }).waitFor();
  const file = (name: string, mimeType: string) => ({ name, mimeType, buffer: readFileSync(fixture(name)) });
  await page.locator('main input[type=file]').first().setInputFiles([
    file('counter-720p30-5s.mp4', 'video/mp4'),
    file('counter-480p24-6s.webm', 'video/webm'),
    { name: 'not-a-video.mp4', mimeType: 'video/mp4', buffer: Buffer.from('this is plain text, not a video') },
    file('counter-1080p60-3s.mp4', 'video/mp4'),
  ]);
  await expect(rows(page)).toHaveCount(4);
  await page.getByLabel('Maximum resolution').selectOption('480');
  await page.locator('[data-run]').click();
  await expect(page.getByText(/3 done · 1 failed/)).toBeVisible({ timeout: 240_000 });
  // The fake file failed with a reason, in its own row; the others went on.
  await expect(rows(page).filter({ hasText: 'not-a-video.mp4' })).toContainText('Failed');

  const files = await downloads(page);
  expect(files.map((f) => f.name).sort()).toEqual(['counter-1080p60-3s-compressed.mp4', 'counter-480p24-6s-compressed.mp4', 'counter-720p30-5s-compressed.mp4']);
  const expected: Record<string, { duration: number; width: number; height: number }> = {
    'counter-720p30-5s-compressed.mp4': { duration: 5, width: 854, height: 480 },
    'counter-480p24-6s-compressed.mp4': { duration: 6, width: 854, height: 480 },
    'counter-1080p60-3s-compressed.mp4': { duration: 3, width: 854, height: 480 },
  };
  for (const f of files) {
    const m = await inspectInNode(f.path);
    const want = expected[f.name]!;
    expect(m.mime, f.name).toContain('mp4');
    expect(m.duration, f.name).toBeCloseTo(want.duration, 0);
    // A 480-line source is already at the limit and keeps its own width.
    expect(m.video?.height, f.name).toBe(480);
    expect(Math.abs((m.video?.width ?? 0) - want.width), f.name).toBeLessThanOrEqual(2);
    expect(m.audio, `${f.name} keeps its sound`).not.toBeNull();
  }

  await page.getByRole('button', { name: /Bundle all 3 into a ZIP/ }).click();
  const [zipDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download all/ }).click()]);
  const entries = readStoredZip(new Uint8Array(readFileSync((await zipDl.path())!)));
  expect(entries.map((e) => e.name).sort()).toEqual(Object.keys(expected).sort());
  expect(entries.every((e) => e.crcOk)).toBe(true);
});

test('batch video: convert to WebM without audio; retry runs only what is left', async ({ page }) => {
  await page.goto('/tools/batch-video');
  await page.getByRole('button', { name: 'Choose files' }).waitFor();
  await page.locator('main input[type=file]').first().setInputFiles([fixture('counter-720p30-5s.mp4'), fixture('counter-1080p60-3s.mp4')]);
  await page.getByLabel('What to do').selectOption('convert');
  await page.getByLabel('Output format').selectOption('webm');
  await page.getByLabel('Keep audio').setChecked(false);
  await page.locator('[data-run]').click();
  await expect(page.getByText(/^2 done/)).toBeVisible({ timeout: 240_000 });
  // Nothing left to do: the run button is disabled.
  await expect(page.locator('[data-run]')).toBeDisabled();
  for (const f of await downloads(page)) {
    expect(f.name).toMatch(/-converted\.webm$/);
    const m = await inspectInNode(f.path);
    expect(m.mime).toContain('webm');
    expect(m.audio).toBeNull();
    expect(m.video).not.toBeNull();
  }
});

/** A PNG of the given size, drawn in the page. */
async function png(page: Page, name: string, width: number, height: number, color: string) {
  await page.setContent(`<body style="margin:0"><div style="width:${width}px;height:${height}px;background:${color}"></div></body>`);
  await page.setViewportSize({ width: Math.max(width, 200), height: Math.max(height, 200) });
  const buffer = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  return { name, mimeType: 'image/png', buffer };
}

const isJpeg = (b: Buffer) => b.subarray(0, 2).toString('hex') === 'ffd8';
const isWebp = (b: Buffer) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
/** Width and height from a JPEG's SOF marker. */
function jpegSize(b: Buffer): { width: number; height: number } {
  let i = 2;
  while (i < b.length) {
    const marker = b.readUInt16BE(i);
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xffc0 && marker <= 0xffcf && marker !== 0xffc4 && marker !== 0xffc8 && marker !== 0xffcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error('no SOF marker');
}

test('batch images: JPEG; same names stay apart; images under the largest side keep their size', async ({ page }) => {
  const a = await png(page, 'photo.png', 800, 400, 'tomato');
  const b = await png(page, 'photo.png', 400, 800, 'steelblue');
  const c = await png(page, 'small.png', 200, 100, 'gold');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tools/batch-image');
  await page.getByRole('button', { name: 'Choose files' }).waitFor();
  await page.locator('main input[type=file]').first().setInputFiles([a, b, c]);
  await page.getByLabel('Save as').selectOption('jpeg');
  await page.getByLabel('Largest side').selectOption('1280');
  // 1280 is the smallest offered; use it to check images under the limit are left alone.
  await page.locator('[data-run]').click();
  await expect(page.getByText(/^3 done/)).toBeVisible({ timeout: 60_000 });
  const files = await downloads(page);
  // Two inputs named photo.png must not overwrite each other.
  expect(files.map((f) => f.name).sort()).toEqual(['photo-converted (2).jpg', 'photo-converted.jpg', 'small-converted.jpg']);
  const sizes = files.map((f) => {
    const bytes = readFileSync(f.path);
    expect(isJpeg(bytes), f.name).toBe(true);
    return jpegSize(bytes);
  });
  expect(sizes).toContainEqual({ width: 800, height: 400 });
  expect(sizes).toContainEqual({ width: 400, height: 800 });
  expect(sizes).toContainEqual({ width: 200, height: 100 });
});

test('batch images: WebP shrunk to fit 1080 px', async ({ page }) => {
  const big = await png(page, 'wide.png', 1600, 900, 'seagreen');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tools/batch-image');
  await page.getByRole('button', { name: 'Choose files' }).waitFor();
  await page.locator('main input[type=file]').first().setInputFiles([big, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') }]);
  await page.getByLabel('Save as').selectOption('webp');
  await page.getByLabel('Largest side').selectOption('1080');
  await page.locator('[data-run]').click();
  await expect(page.getByText(/1 done · 1 failed/)).toBeVisible({ timeout: 60_000 });
  const [f] = await downloads(page);
  const bytes = readFileSync(f!.path);
  expect(isWebp(bytes)).toBe(true);
  // VP8/VP8L/VP8X size check via the browser itself.
  const dims = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/webp;base64,${b64}`)).blob());
    return { width: bmp.width, height: bmp.height };
  }, bytes.toString('base64'));
  expect(dims).toEqual({ width: 1080, height: 608 });
});
