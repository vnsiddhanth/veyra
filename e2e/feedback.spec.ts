import { expect, test } from '@playwright/test';

test('report a problem builds a prefilled email and GitHub issue', async ({ page }) => {
  await page.goto('/feedback?type=bug&tool=merge-videos&error=Export%20failed');
  await expect(page.getByRole('heading', { name: 'Report a problem' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'vishnubhotla.siddhanth@gmail.com' })).toBeVisible();
  await expect(page.getByLabel('Where?')).toHaveValue('merge-videos');
  await expect(page.getByLabel('What happened?')).toHaveValue(/Export failed/);

  await page.getByLabel('Steps to reproduce (optional)').fill('1. Add two files\n2. Press Merge');
  const mail = await page.getByRole('link', { name: 'Send by email' }).getAttribute('href');
  expect(mail).toMatch(/^mailto:vishnubhotla\.siddhanth@gmail\.com\?subject=/);
  const decoded = decodeURIComponent(mail!);
  expect(decoded).toContain('[Veyra Bug] Merge videos: I got this error: Export failed');
  expect(decoded).toContain('Steps to reproduce:');
  expect(decoded).toContain('Browser:');

  await page.getByRole('checkbox', { name: /Include browser details/ }).uncheck();
  expect(decodeURIComponent((await page.getByRole('link', { name: 'Send by email' }).getAttribute('href'))!)).not.toContain('Browser:');

  const issue = await page.getByRole('link', { name: 'Open a GitHub issue' }).getAttribute('href');
  expect(issue).toMatch(/^https:\/\/github\.com\/vnsiddhanth\/veyra\/issues\/new\?title=/);
});

test('an idea needs a description before it can be sent', async ({ page }) => {
  await page.goto('/feedback');
  await page.getByRole('radio', { name: /Idea/ }).check();
  await expect(page.getByRole('link', { name: 'Send by email' })).toHaveAttribute('aria-disabled', 'true');
  await page.getByLabel('What would you like?').fill('Music for slideshows');
  await expect(page.getByRole('link', { name: 'Send by email' })).toHaveAttribute('aria-disabled', 'false');
});

test('tool errors suggest fixes and report in place without losing the page', async ({ page }) => {
  await page.goto('/tools/compress-video');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles({ name: 'my-secret-clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video') });
  const alert = page.getByRole('alert');
  const report = alert.getByRole('button', { name: 'Report this problem' });
  await expect(report).toBeVisible({ timeout: 20_000 });
  await expect(alert.getByText('Ways to fix it')).toBeVisible();
  for (const link of await alert.getByRole('link').all()) await expect(link).toHaveAttribute('target', '_blank');

  await report.click();
  const dialog = page.getByRole('dialog', { name: 'Report this problem' });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/tools\/compress-video$/);
  await dialog.getByLabel('What were you trying to do? (optional)').fill('Compressing a phone clip');
  const mail = decodeURIComponent((await dialog.getByRole('link', { name: 'Email' }).getAttribute('href'))!);
  expect(mail).toContain('[Veyra Bug] Compress video: I got this error:');
  expect(mail).toContain('Compressing a phone clip');
  expect(mail).toContain('Browser:');
  expect(mail).not.toContain('my-secret-clip');
  await dialog.getByRole('checkbox', { name: /Include browser details/ }).uncheck();
  expect(decodeURIComponent((await dialog.getByRole('link', { name: 'Email' }).getAttribute('href'))!)).not.toContain('Browser:');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(report).toBeFocused();
  await expect(alert.getByRole('button', { name: 'Choose another file' })).toBeVisible();
});
