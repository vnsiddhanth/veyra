/**
 * Drives the packaged app like a person would: import, edit, export, restart. Usage:
 *   node test/app.test.mjs <path to the packaged executable>
 */
import { _electron } from '@playwright/test';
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

async function open() {
  const app = await _electron.launch({ executablePath, args });
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && console.log('  page error:', m.text().slice(0, 300)));
  page.setDefaultTimeout(30_000);
  await page.waitForLoadState('load');
  return { app, page };
}

/** Type a path into the system's open/save dialog. Windows only: the other systems have no scriptable dialog on CI. */
function answerDialog(path) {
  const script = `Start-Sleep 4; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${path.replace(/[+^%~(){}[\]]/g, '{$&}')}'); Start-Sleep 1; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')`;
  spawn('powershell', ['-NoProfile', '-Sta', '-Command', script], { stdio: 'inherit' });
}

const step = async (name, f) => {
  const t = Date.now();
  await f();
  console.log(`ok  ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
};

let { app, page } = await open();
const media = () => page.locator('aside[aria-label="Media library"]');
const cards = () => media().locator('ul.grid > li');
let projectUrl;
try {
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
      answerDialog(SRC);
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
    const out = join(tmp, 'export.mp4');
    if (process.platform === 'win32') {
      answerDialog(out);
      await dialog.getByRole('button', { name: 'Save to a folder…' }).click();
      await dialog.getByText(/Saved as/).waitFor();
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
    await app.evaluate(({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (u) => void globalThis.opened.push(u);
    });
    await page.evaluate(() => window.open('https://example.com/a'));
    await page.evaluate(() => void (location.href = 'https://example.com/b'));
    await page.waitForTimeout(500);
    assert.match(page.url(), /^veyra:\/\/app\//);
    assert.deepEqual(await app.evaluate(() => globalThis.opened), ['https://example.com/a', 'https://example.com/b']);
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
  await page.screenshot({ path: 'failure.png' }).catch(() => undefined);
  console.error(e);
  process.exitCode = 1;
} finally {
  await app.close().catch(() => undefined);
}
