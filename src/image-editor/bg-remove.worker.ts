/// <reference lib="webworker" />
/**
 * Background removal on the device: a segmentation model finds the subject and returns its alpha
 * matte (0 = background, 255 = subject) at the image's own size. The picture never leaves this thread.
 */
import { pipeline, RawImage } from '@huggingface/transformers';
import { downloadTracker, ensureEngine } from '../ml/onnx-engine';

export interface CutoutRequest {
  image: Blob;
  repo: string;
}

export type CutoutEvent = { type: 'download'; loaded: number; total: number } | { type: 'working' } | { type: 'result'; alpha: Uint8ClampedArray; width: number; height: number } | { type: 'error'; message: string };

const post = (m: CutoutEvent, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);
type Segmenter = (image: RawImage) => Promise<RawImage | RawImage[]>;
let run: Segmenter | null = null;
let loaded: string | null = null;

self.onmessage = async (e: MessageEvent<CutoutRequest>) => {
  try {
    if (loaded !== e.data.repo) {
      const track = downloadTracker((l, t) => post({ type: 'download', loaded: l, total: t }));
      await ensureEngine(track.engine);
      run = (await pipeline('background-removal', e.data.repo, { dtype: 'fp32', device: 'wasm', progress_callback: track.model })) as unknown as Segmenter;
      loaded = e.data.repo;
    }
    post({ type: 'working' });
    const input = await RawImage.fromBlob(e.data.image);
    const out = await run!(input);
    const img = Array.isArray(out) ? out[0]! : out;
    // The result is the picture with the background made transparent: keep only its alpha channel.
    const { width, height, channels, data } = img;
    const alpha = new Uint8ClampedArray(width * height);
    if (channels === 4) for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]!;
    else if (channels === 1) alpha.set(data as Uint8ClampedArray);
    else throw new Error(`Unexpected matte with ${channels} channels.`);
    post({ type: 'result', alpha, width, height }, [alpha.buffer]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
