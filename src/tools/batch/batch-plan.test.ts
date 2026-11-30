import { describe, expect, it } from 'vitest';
import { addToQueue, batchProgress, MAX_ZIP_BYTES, summarize, uniqueNames, zipProblem, type BatchItem } from './batch-plan';

const f = (name: string, size: number) => new File([new Uint8Array(size)], name);

describe('uniqueNames', () => {
  it('keeps distinct names as they are', () => {
    expect(uniqueNames(['a.mp4', 'b.mp4'])).toEqual(['a.mp4', 'b.mp4']);
  });
  it('numbers repeats, ignoring case, and keeps the extension', () => {
    expect(uniqueNames(['clip.mp4', 'clip.mp4', 'CLIP.mp4', 'clip (2).mp4'])).toEqual(['clip.mp4', 'clip (2).mp4', 'CLIP (3).mp4', 'clip (2) (2).mp4']);
  });
  it('handles names without an extension', () => {
    expect(uniqueNames(['notes', 'notes'])).toEqual(['notes', 'notes (2)']);
  });
});

describe('batchProgress', () => {
  it('is 0 for an empty batch', () => expect(batchProgress([])).toBe(0));
  it('counts finished items fully and the working one by its progress', () => {
    expect(
      batchProgress([
        { status: 'done', progress: 1 },
        { status: 'failed', progress: 0.3 },
        { status: 'working', progress: 0.5 },
        { status: 'waiting', progress: 0 },
      ]),
    ).toBeCloseTo(2.5 / 4);
  });
  it('clamps odd progress values', () => {
    expect(batchProgress([{ status: 'working', progress: 7 }])).toBe(1);
  });
});

describe('summarize', () => {
  it('adds sizes only for finished items', () => {
    const items: BatchItem<{ file: File }>[] = [
      { id: '1', file: f('a', 100), status: 'done', progress: 1, result: { file: f('a2', 40) } },
      { id: '2', file: f('b', 50), status: 'failed', progress: 0, error: 'x' },
      { id: '3', file: f('c', 70), status: 'waiting', progress: 0 },
      { id: '4', file: f('d', 70), status: 'skipped', progress: 0 },
    ];
    expect(summarize(items)).toEqual({ done: 1, failed: 1, skipped: 1, waiting: 1, inputBytes: 100, outputBytes: 40 });
  });
});

describe('zipProblem', () => {
  it('needs at least two files', () => expect(zipProblem([10])).toMatch(/one file/));
  it('allows normal batches', () => expect(zipProblem([10, 20])).toBeNull());
  it('refuses batches too large for memory', () => expect(zipProblem([MAX_ZIP_BYTES, 1])).toMatch(/too large/));
});

describe('addToQueue', () => {
  it('fills to the limit and reports the rest', () => {
    expect(addToQueue([1, 2], [3, 4, 5], 4)).toEqual({ queue: [1, 2, 3, 4], rejected: 1 });
  });
  it('rejects everything when full', () => expect(addToQueue([1], [2], 1)).toEqual({ queue: [1], rejected: 1 }));
});
