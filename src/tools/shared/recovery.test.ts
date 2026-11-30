import { describe, expect, it } from 'vitest';
import type { MediaErrorCode } from '@/media-engine';
import { TOOLS } from '@/tools/registry';
import { isChromium, recoveryFor } from './recovery';
import { buildReport, stripFileName } from '@/utils/report';

const CODES: MediaErrorCode[] = [
  'cancelled',
  'unsupported-container',
  'unsupported-codec',
  'corrupt',
  'no-tracks',
  'not-media',
  'worker-crashed',
  'out-of-memory',
  'no-encoder',
  'validation-failed',
  'storage',
  'too-large',
  'unknown',
];
const PAGES = ['/compatibility', '/privacy', ...TOOLS.map((t) => `/tools/${t.slug}`)];

describe('recovery suggestions', () => {
  it('give every error except cancel a headline and at least one fix', () => {
    for (const code of CODES) {
      const r = recoveryFor(code);
      if (code === 'cancelled') expect(r).toBeNull();
      else {
        expect(r!.title.length, code).toBeGreaterThan(5);
        expect(r!.fixes.length, code).toBeGreaterThan(0);
      }
    }
  });

  it('only link to pages that exist', () => {
    for (const code of CODES)
      for (const f of recoveryFor(code)?.fixes ?? []) if (f.href) expect(PAGES, `${code}: ${f.href}`).toContain(f.href);
  });

  it('never tell Chrome or Edge users to switch to Chrome or Edge, but keep a fix for them', () => {
    expect(isChromium('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/142.0 Safari/537.36 Edg/142.0')).toBe(true);
    expect(isChromium('Mozilla/5.0 (Windows NT 10.0; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe(false);
    expect(isChromium('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')).toBe(false);
    for (const code of CODES) {
      const fixes = recoveryFor(code, true)?.fixes ?? [];
      expect(fixes.some((f) => f.label === 'Try Chrome or Edge'), code).toBe(false);
      if (code !== 'cancelled') expect(fixes.length, code).toBeGreaterThan(0);
    }
    expect(recoveryFor('unsupported-codec', false)!.fixes.some((f) => f.label === 'Try Chrome or Edge')).toBe(true);
  });

  it('suggest repair for damaged files', () => {
    expect(recoveryFor('corrupt')!.fixes.map((f) => f.href)).toContain('/tools/repair-video');
  });
});

describe('reports', () => {
  it('never include the file name', () => {
    expect(stripFileName('Cannot read holiday-2026.mov (holiday-2026 header)', 'holiday-2026.mov')).toBe('Cannot read [file] ([file] header)');
    expect(stripFileName('No name here', undefined)).toBe('No name here');
  });

  it('build the same subject for email and GitHub, and leave out browser details on request', () => {
    const r = buildReport({ kind: 'bug', where: 'Trim video', what: 'I got this error: Damaged', info: null });
    expect(r.subject).toBe('[Veyra Bug] Trim video: I got this error: Damaged');
    expect(decodeURIComponent(r.mailto)).toContain(r.subject);
    expect(r.issue).toContain('labels=bug');
    expect(r.body).not.toContain('---');
    expect(buildReport({ kind: 'bug', where: 'x', what: 'y', info: 'Browser: test' }).body).toContain('Browser: test');
  });
});
