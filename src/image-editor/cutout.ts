/** Main-thread side of background removal: runs the model in its own worker; cancelling ends it. */
import { MediaError } from '@/media-engine';
import type { CutoutEvent, CutoutRequest } from './bg-remove.worker';

export interface CutoutModel {
  id: string;
  label: string;
  repo: string;
  bytes: number;
  hint: string;
}

export const CUTOUT_MODELS: CutoutModel[] = [
  { id: 'people', label: 'People', repo: 'Xenova/modnet', bytes: 25_900_000, hint: 'Portraits and people. Quick.' },
  { id: 'objects', label: 'Any subject', repo: 'onnx-community/BiRefNet_lite-ONNX', bytes: 224_000_000, hint: 'Products, pets, objects and people. Slower, best edges.' },
];

export function removeBackground(
  image: Blob,
  repo: string,
  on: { download?(loaded: number, total: number): void; working?(): void } = {},
): { result: Promise<{ alpha: Uint8ClampedArray; width: number; height: number }>; cancel(): void } {
  const worker = new Worker(new URL('./bg-remove.worker.ts', import.meta.url), { type: 'module', name: 'cutout' });
  let rejectFn: (e: unknown) => void = () => undefined;
  const result = new Promise<{ alpha: Uint8ClampedArray; width: number; height: number }>((resolve, reject) => {
    rejectFn = reject;
    worker.onmessage = (e: MessageEvent<CutoutEvent>) => {
      const m = e.data;
      if (m.type === 'download') on.download?.(m.loaded, m.total);
      else if (m.type === 'working') on.working?.();
      else {
        worker.terminate();
        if (m.type === 'result') resolve(m);
        else
          reject(
            new MediaError(
              /memory|allocation/i.test(m.message) ? 'out-of-memory' : 'unknown',
              /fetch|network|Failed to load/i.test(m.message)
                ? 'The background-removal model couldn’t be downloaded. Check your connection and try again; once downloaded it works offline.'
                : /memory|allocation/i.test(m.message)
                  ? 'Not enough memory for this image. Try a smaller image or the People model.'
                  : 'Background removal failed on this layer.',
              m.message,
            ),
          );
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new MediaError('worker-crashed', 'Background removal stopped unexpectedly. Try a smaller image.', e.message));
    };
    worker.postMessage({ image, repo } satisfies CutoutRequest);
  });
  return {
    result,
    cancel() {
      worker.terminate();
      rejectFn(new MediaError('cancelled', 'Cancelled.'));
    },
  };
}

/** Whether a model is already in this browser's cache. */
export async function cutoutCached(repo: string): Promise<boolean> {
  try {
    return (await (await caches.open('transformers-cache')).keys()).some((k) => k.url.includes(repo) && k.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}
