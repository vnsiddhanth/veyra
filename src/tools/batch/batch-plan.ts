/**
 * Pure helpers for batch processing: queue bookkeeping, output names and ZIP limits.
 * Kept free of browser APIs so they can be unit-tested.
 */

export type ItemStatus = 'waiting' | 'working' | 'done' | 'failed' | 'skipped';

export interface BatchItem<R = unknown> {
  id: string;
  file: File;
  status: ItemStatus;
  progress: number;
  result?: R;
  error?: string;
}

/** Largest batch the page accepts at once. Beyond this, browsers struggle to keep the list and outputs. */
export const MAX_BATCH_FILES = 200;
/** ZIP downloads are built in memory; past this size each file is downloaded on its own instead. */
export const MAX_ZIP_BYTES = 1_500_000_000;

/**
 * Make every output name unique: "a.mp4", "a.mp4" → "a.mp4", "a (2).mp4". Case-insensitive, because
 * Windows and macOS treat "A.mp4" and "a.mp4" as the same file when a ZIP is unpacked.
 */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let candidate = name;
    for (let n = 2; seen.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
    seen.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Overall progress of the batch, 0–1: finished items count fully, the working one by its own progress. */
export function batchProgress(items: Pick<BatchItem, 'status' | 'progress'>[]): number {
  if (!items.length) return 0;
  const sum = items.reduce((s, it) => s + (it.status === 'done' || it.status === 'failed' || it.status === 'skipped' ? 1 : it.status === 'working' ? Math.min(1, Math.max(0, it.progress)) : 0), 0);
  return sum / items.length;
}

export interface BatchSummary {
  done: number;
  failed: number;
  skipped: number;
  waiting: number;
  inputBytes: number;
  outputBytes: number;
}

export function summarize<R extends { file: File }>(items: BatchItem<R>[]): BatchSummary {
  const s: BatchSummary = { done: 0, failed: 0, skipped: 0, waiting: 0, inputBytes: 0, outputBytes: 0 };
  for (const it of items) {
    if (it.status === 'done') {
      s.done++;
      s.inputBytes += it.file.size;
      s.outputBytes += it.result?.file.size ?? 0;
    } else if (it.status === 'failed') s.failed++;
    else if (it.status === 'skipped') s.skipped++;
    else s.waiting++;
  }
  return s;
}

/** Whether a ZIP of these outputs can be made in memory, and why not if it can't. */
export function zipProblem(sizes: number[]): string | null {
  if (sizes.length < 2) return 'Only one file is ready, so there is nothing to bundle.';
  if (sizes.length > 65_535) return 'Too many files for one ZIP.';
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total > MAX_ZIP_BYTES) return 'These files are too large to bundle into one ZIP in the browser. Download them one by one instead.';
  return null;
}

/** Add files to the queue, keeping the batch within its limit. Returns the files that did not fit. */
export function addToQueue<T>(queue: T[], incoming: T[], limit = MAX_BATCH_FILES): { queue: T[]; rejected: number } {
  const room = Math.max(0, limit - queue.length);
  return { queue: [...queue, ...incoming.slice(0, room)], rejected: Math.max(0, incoming.length - room) };
}
