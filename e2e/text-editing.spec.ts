/**
 * Text-based editing in the editor, with the real Whisper model (downloads ~70 MB the first time):
 *   SPEECH_TESTS=1 npx playwright test e2e/text-editing.spec.ts
 * A speaking video is made with the app's own Replace audio tool, transcribed in the clip inspector,
 * then cut by deleting words. Checks the timeline model, undo and the exported file's length.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { engineReady, fixture, inspectInNode } from './helpers';

test.skip(!process.env.SPEECH_TESTS, 'downloads the speech model; set SPEECH_TESTS=1');
test.describe.configure({ timeout: 600_000 });

const F = 705_600_000;

async function v1(page: Page): Promise<{ start: number; duration: number; sourceIn: number }[]> {
  return page.evaluate(() => {
    const p = (window as any).__veyra.useProjectStore.getState().history.present;
    const t = p.tracks.find((x: any) => x.name === 'V1');
    return t.clipIds.map((id: string) => ({ start: p.clips[id].start, duration: p.clips[id].duration, sourceIn: p.clips[id].sourceIn }));
  });
}

test('transcribe a clip, cut two words, undo, and export the shorter edit', async ({ page }) => {
  // A 6-second video whose soundtrack is the spoken sentence.
  await page.goto('/tools/replace-audio');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(fixture('counter-480p24-6s.webm'));
  await page.waitForTimeout(1500);
  await page.locator('main input[type=file]').first().setInputFiles(fixture('speech-en-short.wav'));
  await page.getByLabel('Output format').selectOption('mp4');
  await page.locator('[data-run]').click();
  await expect(page.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 120_000 });
  const [vid] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).first().click()]);
  const speaking = { name: 'speaking.mp4', mimeType: 'video/mp4', buffer: readFileSync((await vid.path())!) };

  await page.goto('/editor');
  await page.getByRole('button', { name: /New project|Create your first project/ }).first().click();
  await engineReady(page);
  await page.locator('aside[aria-label="Media library"] input[type=file]').setInputFiles(speaking);
  const card = page.locator('aside[aria-label="Media library"] ul.grid > li').first();
  await card.getByRole('button', { name: 'speaking', exact: true }).click();
  await card.getByRole('button', { name: 'Append to timeline' }).click();
  await page.locator('[data-clip]').first().click();

  await page.getByLabel('Speech model').selectOption('tiny');
  await page.getByLabel('Spoken language').selectOption('en');
  await page.getByRole('button', { name: /transcribe/i }).click();
  const words = page.getByRole('listbox', { name: 'Transcript words' }).getByRole('option');
  await expect(words.first()).toBeVisible({ timeout: 400_000 });
  const texts = (await words.allInnerTexts()).map((t) => t.trim().toLowerCase().replace(/[^a-z]/g, ''));
  expect(texts).toEqual(expect.arrayContaining(['welcome', 'video', 'editor']));

  const before = await v1(page);
  expect(before).toHaveLength(1);
  // The transcript is saved with the project.
  const saved = await page.evaluate(() => (window as any).__veyra.useProjectStore.getState().history.present.assets[0].transcript.words.length);
  expect(saved).toBeGreaterThan(5);

  // Select "video editor" (click, shift-click) and cut.
  await words.nth(texts.indexOf('video')).click();
  await words.nth(texts.indexOf('editor')).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('listbox', { name: 'Transcript words' }).getByRole('option', { selected: true })).toHaveCount(2);
  await page.getByRole('button', { name: /Cut 2 selected words/ }).click();

  const after = await v1(page);
  expect(after).toHaveLength(2);
  const total = (c: { duration: number }[]) => c.reduce((s, x) => s + x.duration, 0) / F;
  const removed = total(before) - total(after);
  expect(removed).toBeGreaterThan(0.4);
  expect(removed).toBeLessThan(2);
  // The gap is closed: the second piece starts where the first ends, and picks up later in the source.
  expect(after[1]!.start).toBe(after[0]!.start + after[0]!.duration);
  expect(after[1]!.sourceIn).toBeGreaterThan(after[0]!.sourceIn + after[0]!.duration);
  // The cut words are gone from what this clip plays.
  await page.locator('[data-clip]').nth(1).click();
  const remaining = (await page.getByRole('listbox', { name: 'Transcript words' }).getByRole('option').allInnerTexts()).map((t) => t.trim().toLowerCase().replace(/[^a-z]/g, ''));
  expect(remaining).not.toContain('video');

  // One undo restores the whole clip.
  await page.keyboard.press('Control+z');
  expect(await v1(page)).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  expect(await v1(page)).toEqual(after);

  // Export: the file is as long as the edited timeline.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export video' });
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 180_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('link', { name: /Download/ }).first().click()]);
  const m = await inspectInNode((await dl.path())!);
  expect(Math.abs(m.duration - total(after))).toBeLessThan(0.1);
});
