/** Phase 9: automated accessibility audit (axe-core, WCAG 2.1 A/AA) of every page type. */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { engineReady, fixture } from './helpers';

async function audit(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const report = serious.map((v) => `${v.id} (${v.impact}): ${v.help} → ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(report, `${name}:\n${report.join('\n')}`).toEqual([]);
}

for (const [name, path] of [
  ['home', '/'],
  ['tool directory', '/tools'],
  ['tool page', '/tools/compress-video'],
  ['privacy', '/privacy'],
  ['compatibility', '/compatibility'],
  ['benchmark', '/benchmark'],
  ['guide', '/guide'],
  ['report a problem', '/feedback'],
  ['for filmmakers', '/filmmakers'],
  ['desktop app', '/download'],
  ['film tool', '/tools/remove-background-noise'],
  ['batch tool', '/tools/batch-video'],
  ['automatic subtitles', '/tools/auto-subtitles'],
  ['image editor', '/tools/image-editor'],
  ['projects', '/editor'],
] as const) {
  test(`a11y: ${name}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await audit(page, name);
  });
  if (path !== '/editor')
    test(`a11y (dark): ${name}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await audit(page, `${name} (dark)`);
    });
}

test('a11y: editor workspace with a clip, and the export dialog', async ({ page }) => {
  await page.goto('/editor');
  await page.getByRole('button', { name: /New project|Create your first project/ }).first().click();
  await engineReady(page);
  await page.locator('aside[aria-label="Media library"] input[type=file]').setInputFiles(fixture('counter-720p30-5s.mp4'));
  const card = page.locator('aside[aria-label="Media library"] ul.grid > li').first();
  await card.getByRole('button', { name: 'counter-720p30-5s', exact: true }).click();
  await card.getByRole('button', { name: 'Append to timeline' }).click();
  await page.locator('[data-clip]').first().click();
  await audit(page, 'editor');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await audit(page, 'export dialog');
});

test('a11y: image editor workspace with layers, batch list, and automatic subtitles with a file', async ({ page }) => {
  await page.goto('/tools/image-editor');
  await page.getByRole('button', { name: /Instagram square/ }).click();
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await page.getByRole('button', { name: 'Erase' }).first().click();
  await audit(page, 'image editor workspace');

  await page.goto('/tools/batch-video');
  await page.getByRole('button', { name: 'Choose files' }).waitFor();
  await page.locator('main input[type=file]').first().setInputFiles([fixture('counter-720p30-5s.mp4'), fixture('counter-1080p60-3s.mp4')]);
  await expect(page.getByRole('list', { name: 'Files in this batch' }).getByRole('listitem')).toHaveCount(2);
  await audit(page, 'batch list');

  await page.goto('/tools/auto-subtitles');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(fixture('speech-en-short.wav'));
  await expect(page.locator('[data-run]')).toBeVisible();
  await audit(page, 'automatic subtitles with a file');
});
