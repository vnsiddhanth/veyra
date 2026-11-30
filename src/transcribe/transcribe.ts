/**
 * Main-thread side of on-device speech-to-text: pull the speech out of a file as 16 kHz mono with the
 * media engine, then hand it to the Whisper worker. Cancelling ends the worker immediately.
 */
import { mediaEngine, MediaError } from '@/media-engine';
import type { TranscribeEvent, TranscribeRequest } from './transcribe.worker';
import { cleanWords, quietCuts, wavToFloat32, type Word } from './words';

const RATE = 16_000;

/** The file's sound as 16 kHz mono floats, the format Whisper reads. */
export async function speechAudio(file: Blob, onProgress?: (p: number) => void): Promise<Float32Array> {
  const job = mediaEngine.convert(file, { container: 'wav', fileName: 'speech', video: { discard: true }, audio: { codec: 'pcm-s16', sampleRate: RATE, numberOfChannels: 1 } });
  if (onProgress) job.onProgress(onProgress);
  const r = await job.result;
  try {
    const { samples, sampleRate } = wavToFloat32(await r.file.arrayBuffer());
    if (sampleRate !== RATE) throw new MediaError('validation-failed', `Expected 16 kHz audio, got ${sampleRate} Hz.`);
    return samples;
  } finally {
    void mediaEngine.releaseOutput(r);
  }
}

export interface TranscribeOptions {
  repo: string;
  language: string | null;
  task: 'transcribe' | 'translate';
  onDownload?(loaded: number, total: number): void;
  onReady?(): void;
  /** 0–1, with the words found so far. */
  onProgress?(done: number, words: Word[]): void;
}

export function transcribe(samples: Float32Array, o: TranscribeOptions): { result: Promise<Word[]>; cancel(): void } {
  const worker = new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module', name: 'speech' });
  let settle: { reject(e: unknown): void } | null = null;
  const result = new Promise<Word[]>((resolve, reject) => {
    settle = { reject };
    const sofar: Word[] = [];
    worker.onmessage = (e: MessageEvent<TranscribeEvent>) => {
      const m = e.data;
      if (m.type === 'download') o.onDownload?.(m.loaded, m.total);
      else if (m.type === 'ready') o.onReady?.();
      else if (m.type === 'progress') {
        sofar.push(...m.words);
        o.onProgress?.(m.done, cleanWords(sofar));
      } else if (m.type === 'result') {
        worker.terminate();
        resolve(cleanWords(m.words));
      } else {
        worker.terminate();
        reject(new MediaError(/memory|allocation/i.test(m.message) ? 'out-of-memory' : 'unknown', downloadHelp(m.message), m.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new MediaError('worker-crashed', 'The speech engine stopped unexpectedly. Try the Fast model, or close other tabs to free memory.', e.message));
    };
    const msg: TranscribeRequest = { audio: samples, sampleRate: RATE, windows: quietCuts(samples, RATE), repo: o.repo, language: o.language, task: o.task };
    worker.postMessage(msg);
  });
  return {
    result,
    cancel() {
      worker.terminate();
      settle?.reject(new MediaError('cancelled', 'Cancelled.'));
    },
  };
}

function downloadHelp(message: string): string {
  if (/fetch|network|Failed to load|NetworkError|ERR_/i.test(message)) return 'The speech model couldn’t be downloaded. Check your connection and try again; once downloaded it works offline.';
  if (/memory|allocation|OOM/i.test(message)) return 'Not enough memory for this model. Try the Fast model or a shorter file.';
  return 'Speech recognition failed on this file.';
}

/** Whether the speech engine is already in this browser's cache. */
export async function engineCached(): Promise<boolean> {
  try {
    return (await (await caches.open('veyra-speech-engine')).keys()).length > 0;
  } catch {
    return false;
  }
}

/** Whether a model is already in the browser's cache (no download needed). */
export async function modelCached(repo: string): Promise<boolean> {
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    return keys.some((k) => k.url.includes(repo) && /decoder_model_merged/.test(k.url));
  } catch {
    return false;
  }
}
