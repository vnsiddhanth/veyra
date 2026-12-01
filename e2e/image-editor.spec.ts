/**
 * Layered image editor: every check reads the exported file's own pixels (decoded in the page from the
 * downloaded bytes), so it proves what a person actually gets.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.describe.configure({ timeout: 180_000 });

/** A PNG drawn in the page: left half blue, right half yellow. */
async function photo(page: Page, width = 400, height = 200) {
  await page.setViewportSize({ width: Math.max(width, 400), height: Math.max(height, 300) });
  await page.setContent(`<body style="margin:0"><div style="width:${width}px;height:${height}px;background:linear-gradient(90deg,#0050ff 50%,#ffd000 50%)"></div></body>`);
  const buffer = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  await page.setViewportSize({ width: 1400, height: 1000 });
  return { name: 'photo.png', mimeType: 'image/png', buffer };
}

async function open(page: Page) {
  await page.goto('/tools/image-editor');
  await page.getByRole('button', { name: 'Choose images' }).waitFor();
}

/** Save as PNG and return a function that reads RGBA at a pixel of the exported file. */
async function exportPng(page: Page) {
  await page.getByLabel('Export format').selectOption('png');
  await page.getByRole('button', { name: /Save as PNG/ }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download \d+×\d+/ }).click()]);
  const bytes = readFileSync((await dl.path())!);
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  const b64 = bytes.toString('base64');
  const size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  const at = (x: number, y: number) =>
    page.evaluate(
      async ([data, px, py]) => {
        // Decoded from the bytes directly (the site's security policy forbids fetching data: URLs).
        const raw = Uint8Array.from(atob(data as string), (ch) => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return [...g.getImageData(px as number, py as number, 1, 1).data];
      },
      [b64, x, y] as const,
    );
  return { size, at };
}

const near = (a: number[], b: number[], tol = 12) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

test('open a photo: the canvas takes its size, and a plain export is the photo itself', async ({ page }) => {
  const file = await photo(page);
  await open(page);
  await page.locator('main input[type=file]').first().setInputFiles(file);
  await expect(page.getByRole('img', { name: /Canvas, 400×200, 1 layer/ })).toBeVisible();
  const out = await exportPng(page);
  expect(out.size).toEqual({ width: 400, height: 200 });
  expect(near(await out.at(50, 100), [0, 80, 255, 255])).toBe(true);
  expect(near(await out.at(350, 100), [255, 208, 0, 255])).toBe(true);
});

test('layers: a rectangle over the photo, dragged, half transparent, then multiply; undo and redo', async ({ page }) => {
  const file = await photo(page);
  await open(page);
  await page.locator('main input[type=file]').first().setInputFiles(file);
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await expect(page.getByRole('list', { name: 'Layers' }).getByRole('listitem')).toHaveCount(2);
  // The new rectangle (red, 67 px, centred) is selected. Fill it white so blending is easy to read.
  await page.getByLabel('Fill colour').fill('#ffffff');
  await page.getByLabel('Shape width').fill('100');
  await page.getByLabel('Shape height').fill('100');

  // Drag it 100 px to the right (canvas shown at 1:1 or smaller; convert with the shown size).
  const canvas = page.getByTestId('image-editor-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  const k = box.width / 400;
  await page.mouse.move(box.x + 200 * k, box.y + 100 * k);
  await page.mouse.down();
  await page.mouse.move(box.x + 250 * k, box.y + 100 * k, { steps: 5 });
  await page.mouse.move(box.x + 300 * k, box.y + 100 * k, { steps: 5 });
  await page.mouse.up();

  let out = await exportPng(page);
  // White square now centred at x = 300, over the yellow half; the blue half is untouched.
  expect(near(await out.at(300, 100), [255, 255, 255, 255])).toBe(true);
  expect(near(await out.at(200, 100), [0, 80, 255, 255]) || near(await out.at(200, 100), [255, 208, 0, 255])).toBe(true);
  expect(near(await out.at(100, 100), [0, 80, 255, 255])).toBe(true);

  // Multiply with white leaves the yellow below unchanged.
  await page.getByLabel('Blend mode').selectOption('multiply');
  out = await exportPng(page);
  expect(near(await out.at(300, 100), [255, 208, 0, 255])).toBe(true);

  // Undo the blend: white again. Redo: yellow again.
  await page.getByRole('button', { name: 'Undo' }).click();
  out = await exportPng(page);
  expect(near(await out.at(300, 100), [255, 255, 255, 255])).toBe(true);
  await page.getByRole('button', { name: 'Redo' }).click();
  out = await exportPng(page);
  expect(near(await out.at(300, 100), [255, 208, 0, 255])).toBe(true);

  // 50% opacity in Normal mode: halfway between white and yellow.
  await page.getByLabel('Blend mode').selectOption('source-over');
  await page.getByLabel('Opacity').fill('0.5');
  out = await exportPng(page);
  expect(near(await out.at(300, 100), [255, 232, 128, 255], 10)).toBe(true);
});

test('mask: erase the middle of a layer with the brush, then undo the stroke', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /YouTube thumbnail/ }).click(); // 1280×720, white
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await page.getByLabel('Shape width').fill('1280');
  await page.getByLabel('Shape height').fill('720');
  await page.getByRole('button', { name: 'Erase' }).first().click();
  await page.getByLabel('Brush size').fill('200');
  await page.getByLabel('Hardness').fill('1');
  // The sliders sit lower in the side panel; bring the canvas back into view before measuring it.
  await page.getByTestId('image-editor-canvas').scrollIntoViewIfNeeded();
  const box = (await page.getByTestId('image-editor-canvas').boundingBox())!;
  const k = box.width / 1280;
  await page.mouse.move(box.x + 640 * k, box.y + 360 * k);
  await page.mouse.down();
  await page.mouse.move(box.x + 660 * k, box.y + 360 * k, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('list', { name: 'Layers' })).toContainText('mask');

  let out = await exportPng(page);
  expect(near(await out.at(650, 360), [255, 255, 255, 255])).toBe(true); // erased: the white canvas shows
  expect(near(await out.at(100, 100), [255, 90, 60, 255])).toBe(true); // the rest of the red layer stays

  await page.getByRole('button', { name: 'Undo' }).click();
  out = await exportPng(page);
  expect(near(await out.at(650, 360), [255, 90, 60, 255])).toBe(true);
});

test('transparent canvas exports transparent pixels; text layers render', async ({ page }) => {
  await open(page);
  await page.getByLabel('Transparent background').check();
  await page.getByRole('button', { name: /Instagram square/ }).click();
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.getByLabel('Text', { exact: true }).fill('HELLO');
  await page.getByLabel('Text colour').fill('#00ff00');
  const out = await exportPng(page);
  expect(out.size).toEqual({ width: 1080, height: 1080 });
  expect((await out.at(5, 5))[3]).toBe(0);
  // Some green text pixels around the centre.
  let green = 0;
  for (let x = 400; x < 680; x += 8) {
    const px = await out.at(x, 540);
    if (px[1]! > 200 && px[0]! < 80 && px[3]! > 200) green++;
  }
  expect(green).toBeGreaterThan(3);
});

test('remove background with the on-device People model', async ({ page }) => {
  test.skip(!process.env.AI_TESTS, 'downloads a 26 MB model; set AI_TESTS=1');
  test.setTimeout(400_000);
  const file = await photo(page, 320, 240);
  await open(page);
  await page.locator('main input[type=file]').first().setInputFiles(file);
  await page.getByRole('button', { name: /Remove background: People/ }).click();
  await expect(page.getByRole('list', { name: 'Layers' })).toContainText('mask', { timeout: 300_000 });
  await page.getByLabel('Transparent').check();
  const out = await exportPng(page);
  // A synthetic picture has no person, so most of it should be treated as background.
  let transparent = 0;
  for (let x = 10; x < 320; x += 40) for (let y = 10; y < 240; y += 40) if ((await out.at(x, y))[3]! < 128) transparent++;
  expect(transparent).toBeGreaterThan(10);
});
