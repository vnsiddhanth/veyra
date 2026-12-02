/**
 * Image tools with exact results: output size, real file format (from the file's own bytes) and
 * that photos with transparency become white, not black, as JPEG.
 */
import { expect, test, type Page } from '@playwright/test';
import { downloadFrom, drawnPng } from './helpers';

/** A 640×360 PNG; `transparent` leaves the right half see-through. */
async function png(page: Page, transparent = false) {
  return drawnPng(page, 'photo.png', 640, 360, [{ x: 0, y: 0, w: transparent ? 320 : 640, h: 360, color: 'tomato' }]);
}

async function open(page: Page, slug: string, transparent = false) {
  const file = await png(page, transparent);
  await page.goto(`/tools/${slug}`);
  await page.locator('main input[type=file]').first().setInputFiles(file);
  await expect(page.getByRole('img', { name: 'Preview of the result' }).or(page.getByRole('img', { name: 'Crop preview' }))).toBeVisible({ timeout: 20_000 });
}

/** Save and download. Firefox shows JPEG and WebP results instead of downloading them, so the file is read from the link there. */
async function save(page: Page): Promise<{ download: { suggestedFilename(): string }; bytes: Buffer }> {
  await page.locator('[data-run]').click();
  await expect(page.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 30_000 });
  const { name, bytes } = await downloadFrom(page, page.getByRole('link', { name: 'Download', exact: true }));
  return { download: { suggestedFilename: () => name }, bytes };
}

const isPng = (b: Buffer) => b.subarray(0, 4).toString('hex') === '89504e47';
const isJpeg = (b: Buffer) => b.subarray(0, 2).toString('hex') === 'ffd8';
const isWebp = (b: Buffer) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
/** PNG width and height from the IHDR chunk. */
const pngSize = (b: Buffer) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) });

test('resize to half keeps proportions and stays PNG', async ({ page }) => {
  await open(page, 'resize-image');
  await page.getByLabel('Quick size').selectOption('pct:50');
  await expect(page.getByText(/Result: 320×180 PNG/)).toBeVisible();
  const { download, bytes } = await save(page);
  expect(download.suggestedFilename()).toBe('photo-resized.png');
  expect(isPng(bytes)).toBe(true);
  expect(pngSize(bytes)).toEqual({ width: 320, height: 180 });
});

test('a social size crops to shape instead of stretching', async ({ page }) => {
  await open(page, 'resize-image');
  await page.getByLabel('Quick size').selectOption('fill:1080x1350');
  await expect(page.getByText(/Result: 1080×1350 PNG/)).toBeVisible();
  const { bytes } = await save(page);
  expect(pngSize(bytes)).toEqual({ width: 1080, height: 1350 });
});

test('crop to a square', async ({ page }) => {
  await open(page, 'crop-image');
  await page.getByLabel('Aspect').selectOption('1:1');
  const { bytes } = await save(page);
  expect(pngSize(bytes)).toEqual({ width: 360, height: 360 });
});

test('rotate a quarter turn swaps width and height', async ({ page }) => {
  await open(page, 'rotate-image');
  await page.getByRole('button', { name: 'Rotate right' }).click();
  const { bytes } = await save(page);
  expect(pngSize(bytes)).toEqual({ width: 360, height: 640 });
});

test('compress a PNG gives a smaller WebP', async ({ page }) => {
  await open(page, 'compress-image');
  await expect(page.getByLabel('Save as')).toHaveValue('webp');
  const { download, bytes } = await save(page);
  expect(download.suggestedFilename()).toBe('photo-compressed.webp');
  expect(isWebp(bytes)).toBe(true);
  await expect(page.getByText(/% smaller/)).toBeVisible();
});

test('WebP still works where the canvas cannot write it (Safari): the built-in encoder takes over', async ({ page }) => {
  // Make this browser behave like Safari: asked for WebP, the canvas quietly returns a PNG.
  await page.addInitScript(() => {
    const asSafari = (type?: string) => (type === 'image/webp' ? 'image/png' : type);
    const oc = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = function (o?: ImageEncodeOptions) {
      return oc.call(this, { ...o, type: asSafari(o?.type) });
    };
    const tb = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback, type?: string, q?: number) {
      return tb.call(this, cb, asSafari(type), q);
    };
  });
  await open(page, 'compress-image');
  await expect(page.getByLabel('Save as')).toHaveValue('webp');
  const { download, bytes } = await save(page);
  expect(download.suggestedFilename()).toBe('photo-compressed.webp');
  expect(isWebp(bytes)).toBe(true);
  await expect(page.getByText(/% smaller/)).toBeVisible();
});

test('convert to JPEG makes see-through areas white, not black', async ({ page }) => {
  await open(page, 'convert-image', true);
  await expect(page.getByLabel('Save as')).toHaveValue('jpeg');
  const { download, bytes } = await save(page);
  expect(download.suggestedFilename()).toBe('photo-converted.jpg');
  expect(isJpeg(bytes)).toBe(true);
  const rightHalf = await page.evaluate(async (b64) => {
    const raw = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([raw], { type: 'image/jpeg' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return [...ctx.getImageData(600, 180, 1, 1).data];
  }, bytes.toString('base64'));
  expect(rightHalf[0]).toBeGreaterThan(240);
  expect(rightHalf[1]).toBeGreaterThan(240);
  expect(rightHalf[2]).toBeGreaterThan(240);
});

test('an unreadable file explains itself and the tool still works after', async ({ page }) => {
  const good = await png(page);
  await page.goto('/tools/resize-image');
  await page.locator('main input[type=file]').first().setInputFiles({ name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not an image') });
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('HEIC photos', { timeout: 20_000 });
  await alert.getByRole('button', { name: 'Choose another file' }).click();
  await page.locator('main input[type=file]').first().setInputFiles(good);
  await expect(page.getByText(/Result: 640×360 PNG/)).toBeVisible({ timeout: 20_000 });
});
