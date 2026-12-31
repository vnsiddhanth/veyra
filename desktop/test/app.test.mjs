/**
 * Drives the packaged app like a person would: import, edit, export, restart. Usage:
 *   node test/app.test.mjs <path to the packaged executable>
 */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, inspectInNode } from '../../e2e/helpers.ts';

const executablePath = process.argv[2];
const tmp = mkdtempSync(join(tmpdir(), 'veyra-desktop-'));
// GitHub's Linux machines cannot run Chromium's sandbox from an unpacked folder.
const args = [`--user-data-dir=${join(tmp, 'profile')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
const SRC = fixture('counter-720p30-5s.mp4');

const PORT = 9333;
const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Start the app the way a double-click does, and attach to its window. */
async function open() {
  const proc = spawn(executablePath, [...args, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
  const exited = new Promise((ok) => proc.once('exit', ok));
  let browser;
  let last;
  for (let i = 0; !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 5000 }).catch((e) => void (last = e));
    if (!browser && (i > 30 || proc.exitCode !== null)) {
      proc.kill();
      throw new Error(`Could not attach to the app (exit code ${proc.exitCode}).`, { cause: last });
    }
    if (!browser) await delay(500);
  }
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent('page'));
  page.on('console', (m) => m.type() === 'error' && console.log('  page error:', m.text().slice(0, 300)));
  page.setDefaultTimeout(30_000);
  await page.waitForLoadState('load');
  const close = async () => {
    const session = await browser.newBrowserCDPSession();
    void session.send('Browser.close').catch(() => undefined);
    const clean = await Promise.race([exited.then(() => true), delay(10_000).then(() => false)]);
    if (clean) return;
    console.log('  the app did not quit within 10 s; ending it');
    proc.kill();
    await exited;
  };
  return { app: { close, windows: () => context.pages() }, page };
}

/** Type into the system's dialogs, one after another. Windows only: the other systems have no scriptable dialog on CI. */
function answerDialogs(...texts) {
  const send = (keys) => `Start-Sleep 4; [System.Windows.Forms.SendKeys]::SendWait('${keys}')`;
  const lines = texts.map((t) => send(`${t.replace(/[+^%~(){}[\]]/g, '{$&}')}{ENTER}`));
  spawn('powershell', ['-NoProfile', '-Sta', '-Command', ['Add-Type -AssemblyName System.Windows.Forms', ...lines].join('; ')], { stdio: 'inherit' });
}

const step = async (name, f) => {
  const t = Date.now();
  await f();
  console.log(`ok  ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
};

let app;
let page;
const media = () => page.locator('aside[aria-label="Media library"]');
const cards = () => media().locator('ul.grid > li');
let projectUrl;
try {
  ({ app, page } = await open());
  await step('opens the editor, isolated, without Node.js access', async () => {
    assert.match(page.url(), /^veyra:\/\/app\/editor/);
    const env = await page.evaluate(async () => {
      const enc = async (C, c) => (await C.isConfigSupported(c)).supported;
      return {
        isolated: crossOriginIsolated,
        node: typeof globalThis.require + typeof globalThis.process,
        h264: await enc(VideoEncoder, { codec: 'avc1.640028', width: 1920, height: 1080, bitrate: 5e6 }),
        aac: await enc(AudioEncoder, { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }),
        opus: await enc(AudioEncoder, { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 }),
      };
    });
    console.log('  engine:', JSON.stringify(env));
    assert.equal(env.isolated, true);
    assert.equal(env.node, 'undefinedundefined');
    assert.equal(env.h264, true);
  });

  await step('imports a video and puts it on the timeline', async () => {
    await page.getByRole('button', { name: /New project|Create your first project/ }).first().click();
    await page.waitForURL(/\/editor\/prj_/);
    if (process.platform === 'win32') {
      answerDialogs(SRC);
      await media().getByRole('button', { name: 'Import' }).first().click();
    } else await media().locator('input[type=file]').setInputFiles(SRC);
    const card = cards().first();
    await card.getByRole('button', { name: 'counter-720p30-5s', exact: true }).click();
    await card.getByRole('button', { name: 'Append to timeline' }).click();
    await page.locator('[data-clip]').first().waitFor();
    projectUrl = page.url();
  });

  await step('exports an MP4 that checks out', async () => {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export video' });
    await dialog.getByLabel('Format').selectOption('mp4');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const link = dialog.getByRole('link', { name: 'Download' });
    await link.waitFor({ timeout: 90_000 });
    const out = process.platform === 'win32' ? join(import.meta.dirname, '..', 'release', `export-${Date.now()}.mp4`) : join(tmp, 'export.mp4');
    if (process.platform === 'win32') {
      // The temporary folder is inside AppData, which is off limits: the app says so, and Enter picks "Choose another folder".
      answerDialogs(join(tmp, 'blocked.mp4'), '', out);
      await dialog.getByRole('button', { name: 'Save to a folder…' }).click();
      await dialog.getByText(/Saved as export-/).waitFor();
      assert.equal(existsSync(join(tmp, 'blocked.mp4')), false);
    } else {
      const b64 = await link.evaluate(async (a) => {
        const bytes = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
        return btoa(s);
      });
      writeFileSync(out, Buffer.from(b64, 'base64'));
    }
    assert.ok(existsSync(out) && statSync(out).size > 10_000);
    const info = await inspectInNode(out);
    console.log('  file:', JSON.stringify(info));
    assert.equal(info.video?.codec, 'avc');
    assert.ok(info.audio);
    assert.ok(Math.abs(info.duration - 5) < 0.15);
    await dialog.getByRole('button', { name: 'Close' }).click();
  });

  await step('a tool page works', async () => {
    await page.goto('veyra://app/tools/compress-video');
    await page.getByRole('button', { name: 'Choose file' }).first().waitFor();
    await page.locator('main input[type=file]').first().setInputFiles(SRC);
    await page.getByRole('button', { name: 'Compress', exact: true }).click();
    await page.getByText('Done · output verified', { exact: true }).waitFor({ timeout: 90_000 });
  });

  await step('web links do not open inside the app', async () => {
    await page.evaluate(() => window.open('https://example.com/a'));
    await page.evaluate(() => void (location.href = 'https://example.com/b'));
    await page.waitForTimeout(1500);
    assert.match(page.url(), /^veyra:\/\/app\//);
    assert.equal(app.windows().length, 1);
  });

  await step('the project is still there after a restart', async () => {
    await app.close();
    ({ app, page } = await open());
    await page.goto(projectUrl);
    await page.locator('[data-clip]').first().waitFor();
  });
  console.log('All desktop checks passed.');
} catch (e) {
  await page?.screenshot({ path: 'failure.png', timeout: 10_000 }).catch(() => undefined);
  console.error(e);
  process.exitCode = 1;
}
await app?.close().catch(() => undefined);
process.exit();
