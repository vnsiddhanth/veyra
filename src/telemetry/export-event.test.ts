import { describe, expect, it } from 'vitest';
import { currentWhere } from './count';
import { dayOf, parseExportEvent } from './export-event';

describe('parseExportEvent', () => {
  it('accepts a success and drops anything extra', () => {
    expect(parseExportEvent({ where: 'compress-video', outcome: 'ok', fileName: 'holiday.mp4', size: 123, code: 'x' })).toEqual({ where: 'compress-video', outcome: 'ok' });
  });
  it('keeps an error category only for failures', () => {
    expect(parseExportEvent({ where: 'editor', outcome: 'failed', code: 'unsupported-codec' })).toEqual({ where: 'editor', outcome: 'failed', code: 'unsupported-codec' });
  });
  it('refuses free text that could carry personal details', () => {
    expect(parseExportEvent({ where: 'editor', outcome: 'failed', code: 'Could not read C:\\Users\\me\\clip.mp4' })).toEqual({ where: 'editor', outcome: 'failed' });
    expect(parseExportEvent({ where: '/tools/x?file=me.mp4', outcome: 'ok' })).toBeNull();
  });
  it('rejects anything that is not an event', () => {
    for (const bad of [null, 'ok', 3, {}, { where: 'editor' }, { where: 'editor', outcome: 'maybe' }, { where: 'a'.repeat(60), outcome: 'ok' }]) expect(parseExportEvent(bad)).toBeNull();
  });
});

describe('dayOf', () => {
  it('keeps only the UTC date', () => expect(dayOf(Date.UTC(2026, 10, 30, 23, 59))).toBe('2026-11-30'));
});

describe('currentWhere', () => {
  it('names the tool, the editor or other', () => {
    expect(currentWhere('/tools/batch-video')).toBe('batch-video');
    expect(currentWhere('/editor/abc123')).toBe('editor');
    expect(currentWhere('/privacy')).toBe('other');
  });
});
