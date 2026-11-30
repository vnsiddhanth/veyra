/** Temporary diagnostic for image saving in Firefox (removed once fixed). */
import { test } from '@playwright/test';
import { drawnPng } from './helpers';

test('probe image encoding', async ({ page, browserName }) => {
  test.setTimeout(120_000);
  const logs: string[] = [];
  page.on('console', (m) => logs.push(`console.${m.type()}: ${m.text().slice(0, 400)}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.name}: ${e.message} @ ${(e.stack ?? '').split('\n').slice(0, 4).join(' | ')}`));
  await page.goto('/');
  const direct = await page.evaluate(async () => {
    const out: Record<string, string> = {};
    const c = new OffscreenCanvas(64, 64);
    const g = c.getContext('2d')!;
    g.fillStyle = 'teal';
    g.fillRect(0, 0, 64, 64);
    for (const [type, q] of [
      ['image/png', undefined],
      ['image/jpeg', 0.8],
      ['image/webp', 0.75],
      ['image/jpeg', undefined],
    ] as const) {
      const t0 = performance.now();
      try {
        const b = await Promise.race([c.convertToBlob({ type, quality: q }), new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
        out[`${type} q=${q}`] = b ? `${b.type} ${b.size}B ${Math.round(performance.now() - t0)}ms` : 'TIMEOUT';
      } catch (e) {
        out[`${type} q=${q}`] = `THROW ${e}`;
      }
    }
    return out;
  });
  console.log(browserName, 'direct', JSON.stringify(direct));
  const file = await drawnPng(page, 'teal.png', 640, 360, [{ x: 0, y: 0, w: 640, h: 360, color: 'teal' }]);
  for (const slug of ['compress-image', 'convert-image']) {
    await page.goto(`/tools/${slug}`);
    await page.locator('main input[type=file]').first().setInputFiles(file);
    await page.locator('[data-run]').waitFor();
    if (slug === 'convert-image') await page.getByLabel('Save as').selectOption('jpeg');
    await page.locator('[data-run]').click();
    await page.waitForTimeout(8000);
    const state = await page.locator('main').innerText();
    console.log(browserName, slug, 'STATE', state.replace(/\s+/g, ' ').slice(0, 1600));
  }
  console.log(browserName, 'LOGS\n' + logs.filter((l) => !/vite|DevTools|Track|Render|Commit|Link/.test(l)).join('\n'));
});
