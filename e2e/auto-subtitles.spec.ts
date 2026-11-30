/**
 * Automatic subtitles with the real Whisper model, downloaded from Hugging Face (about 100 MB the first
 * time, then cached). Runs against the production build so the live Content Security Policy applies:
 *   npm run build && npx vite preview --port 4173 &  PW_BASE_URL=http://localhost:4173 npx playwright test e2e/auto-subtitles.spec.ts
 * Speech fixtures were made with Windows text-to-speech from the scripts below, so the right answer is known.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { fixture } from './helpers';

test.skip(!process.env.PW_BASE_URL, 'needs the production build (set PW_BASE_URL); downloads the speech model');
test.describe.configure({ timeout: 600_000, mode: 'serial' });

const SHORT = 'Welcome to Veyra. This video editor runs entirely in your browser, and your files never leave your computer.';
const LONG = [
  'Good morning everyone, and thank you for joining this short cooking lesson.',
  'Today we are going to make a simple tomato soup that takes about twenty minutes.',
  'First, chop two onions and three cloves of garlic into small pieces.',
  'Heat a spoon of oil in a large pan, then add the onions and stir them gently.',
  'When the onions turn soft and golden, add the garlic and cook for one more minute.',
  'Now add six ripe tomatoes, a pinch of salt, and a cup of water.',
  'Let everything boil, then lower the heat and leave it for fifteen minutes.',
  'Finally, blend the soup until it is smooth, and serve it with warm bread.',
  'That is all for today. Thank you for watching, and see you next week.',
].join(' ');

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
/** Word error rate: edits needed to turn the result into the reference, per reference word. */
function wer(ref: string, hyp: string): number {
  const r = norm(ref);
  const h = norm(hyp);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array<number>(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0]![j] = j;
  for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
  return d[r.length]![h.length]! / r.length;
}

async function makeSubtitles(page: Page, file: string, model: 'tiny' | 'base') {
  await page.goto('/tools/auto-subtitles');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(file);
  await page.getByLabel('Spoken language').selectOption('en');
  await page.locator(`input[name="speech-model"][value="${model}"]`).check();
  const t0 = Date.now();
  await page.locator('[data-run]').click();
  await expect(page.getByRole('list', { name: 'Subtitles' })).toBeVisible({ timeout: 540_000 });
  const seconds = (Date.now() - t0) / 1000;
  const cues = await page.getByRole('list', { name: 'Subtitles' }).locator('textarea').evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value));
  return { text: cues.join(' ').replace(/\n/g, ' '), cues, seconds };
}

test('asks before downloading, names the size and source, and promises audio stays local', async ({ page }) => {
  await page.goto('/tools/auto-subtitles');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(fixture('speech-en-short.wav'));
  const note = page.getByRole('note').filter({ hasText: 'One-time download' });
  await expect(note).toContainText('huggingface.co');
  await expect(note).toContainText('Your audio is never sent anywhere');
  await expect(page.locator('[data-run]')).toHaveText(/Download and make subtitles/);
});

test('English speech, Fast model: accurate words, readable cues, SRT download', async ({ page }) => {
  const r = await makeSubtitles(page, fixture('speech-en-short.wav'), 'tiny');
  const error = wer(SHORT, r.text);
  console.log(`tiny short: WER ${(error * 100).toFixed(1)}% in ${r.seconds.toFixed(1)} s (incl. first download): ${r.text}`);
  expect(error).toBeLessThan(0.15);
  for (const c of r.cues) for (const line of c.split('\n')) expect(line.length).toBeLessThanOrEqual(42);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download .srt' }).click()]);
  const srt = readFileSync((await dl.path())!, 'utf8');
  expect(srt).toMatch(/^1\r?\n00:00:0\d,\d{3} --> 00:00:\d\d,\d{3}/);
  expect(norm(srt)).toEqual(expect.arrayContaining(['welcome', 'browser', 'computer']));
});

test('47 s of speech across two listening windows, Balanced model: nothing lost at the cut, times in order', async ({ page }) => {
  const r = await makeSubtitles(page, fixture('speech-en-long.wav'), 'base');
  const error = wer(LONG, r.text);
  console.log(`base long: WER ${(error * 100).toFixed(1)}% in ${r.seconds.toFixed(1)} s: ${r.text}`);
  expect(error).toBeLessThan(0.12);
  // The last sentence is near the end of the file: proves the second window was read.
  expect(norm(r.text)).toEqual(expect.arrayContaining(['next', 'week']));
  const times = await page.getByRole('list', { name: 'Subtitles' }).locator('li span').allInnerTexts();
  const starts = times.map((t) => {
    const [m, s] = t.split('→')[0]!.trim().split(':');
    return Number(m) * 60 + Number(s);
  });
  for (let i = 1; i < starts.length; i++) expect(starts[i]!).toBeGreaterThanOrEqual(starts[i - 1]!);
  expect(starts.at(-1)!).toBeGreaterThan(35);
});

test('a second run uses the cached model with no download, and subtitles become a switchable track in the video', async ({ page }) => {
  test.setTimeout(600_000);
  // Make a video that speaks: the counter clip with the short speech as its soundtrack.
  await page.goto('/tools/replace-audio');
  await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
  await page.locator('main input[type=file]').first().setInputFiles(fixture('counter-1080p60-3s.mp4'));
  await page.locator('main input[type=file]').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(1500);
  await page.locator('main input[type=file]').first().setInputFiles(fixture('speech-en-short.wav'));
  await page.locator('[data-run]').click();
  await expect(page.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 120_000 });
  const [vid] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).first().click()]);
  const speaking = (await vid.path())!;

  const load = async () => {
    await page.goto('/tools/auto-subtitles');
    await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
    await page.locator('main input[type=file]').first().setInputFiles({ name: 'speaking.mp4', mimeType: 'video/mp4', buffer: readFileSync(speaking) });
    await page.locator('input[name="speech-model"][value="tiny"]').check();
  };
  // First visit downloads the model.
  await load();
  await page.locator('[data-run]').click();
  await expect(page.getByRole('list', { name: 'Subtitles' })).toBeVisible({ timeout: 300_000 });
  // Coming back later: the model and engine are in this browser, so no consent note, plain button.
  await load();
  await expect(page.getByRole('note').filter({ hasText: 'One-time download' })).toHaveCount(0);
  await expect(page.locator('[data-run]')).toHaveText('Make subtitles');
  await page.locator('[data-run]').click();
  await expect(page.getByRole('list', { name: 'Subtitles' })).toBeVisible({ timeout: 300_000 });

  await page.getByRole('button', { name: 'Add to the video as a subtitle track' }).click();
  await expect(page.getByText('Done · output verified', { exact: true })).toBeVisible({ timeout: 120_000 });
  const [out] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).last().click()]);
  const bytes = readFileSync((await out.path())!);
  // A WebVTT-in-MP4 track ('wvtt' sample entry) holding the recognised words.
  expect(bytes.includes(Buffer.from('wvtt'))).toBe(true);
  // The clip is 3 s long, so only the first words are spoken in it.
  expect(bytes.includes(Buffer.from('Welcome'))).toBe(true);
  const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  try {
    const kinds = (await input.getTracks()).map((t) => t.type);
    expect(kinds).toEqual(expect.arrayContaining(['video', 'audio']));
  } finally {
    input.dispose();
  }
});
