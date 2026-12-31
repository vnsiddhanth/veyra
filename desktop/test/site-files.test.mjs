import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { candidates, parseSiteHeaders, respond } from '../site-files.mjs';

const root = mkdtempSync(join(tmpdir(), 'veyra-site-'));
mkdirSync(join(root, 'tools'));
writeFileSync(join(root, 'index.html'), 'home');
writeFileSync(join(root, 'tools', 'trim-video.html'), 'trim');
writeFileSync(join(root, 'app.js'), 'js');
writeFileSync(join(root, '..', 'outside.txt'), 'secret');

test('only the /* block of _headers is used', () => {
  const h = parseSiteHeaders('/*\r\n  Cross-Origin-Opener-Policy: same-origin\r\n  Content-Security-Policy: connect-src https://a.b\r\n\r\n/assets/*\r\n  Cache-Control: immutable\r\n');
  assert.deepEqual(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Content-Security-Policy': 'connect-src https://a.b' });
});

test('routes, assets and unknown paths resolve like the website', async () => {
  const get = async (p) => {
    const r = await respond(root, { 'X-Test': '1' }, p);
    return [r.status, await r.text(), r.headers.get('content-type')?.split(';')[0], r.headers.get('x-test')];
  };
  assert.deepEqual(await get('/'), [200, 'home', 'text/html', '1']);
  assert.deepEqual(await get('/tools/trim-video'), [200, 'trim', 'text/html', '1']);
  assert.deepEqual(await get('/editor/prj_1'), [200, 'home', 'text/html', '1']);
  assert.deepEqual(await get('/app.js'), [200, 'js', 'text/javascript', '1']);
  assert.equal((await get('/missing.js'))[0], 404);
});

test('paths cannot leave the site folder', async () => {
  for (const p of ['/../outside.txt', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/..%5coutside.txt', '/%00', '/%']) {
    const r = await respond(root, {}, p);
    assert.notEqual(await r.text(), 'secret', p);
  }
  assert.equal(candidates(root, '/..%2foutside.txt'), null);
});
