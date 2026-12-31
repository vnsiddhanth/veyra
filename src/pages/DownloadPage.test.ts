import { describe, expect, it } from 'vitest';
import { systemFrom } from './DownloadPage';

describe('download page', () => {
  it('highlights the build for the visitor’s computer, and none on phones and tablets', () => {
    expect(systemFrom('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10)).toBe('windows');
    expect(systemFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
    expect(systemFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBeNull();
    expect(systemFrom('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(systemFrom('Mozilla/5.0 (Linux; Android 16; Pixel 9)')).toBeNull();
    expect(systemFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)')).toBeNull();
  });
});
