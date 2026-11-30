/// <reference lib="webworker" />
/**
 * On-device speech-to-text with Whisper (transformers.js + ONNX Runtime, WebAssembly). Receives 16 kHz
 * mono audio and the windows to read, answers with every word and its time. The model is downloaded
 * once from Hugging Face and kept in the browser's cache; audio never leaves this thread.
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
// The engine's small loader is served from this site; its 27 MB WebAssembly binary is too big for the
// host's 25 MB file limit, so it comes from jsDelivr, pinned to the exact installed version.
import ortLoader from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';

export interface TranscribeRequest {
  audio: Float32Array;
  sampleRate: number;
  windows: [number, number][];
  repo: string;
  /** Whisper language code, or null to detect. */
  language: string | null;
  task: 'transcribe' | 'translate';
}

export type TranscribeEvent =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready' }
  | { type: 'progress'; done: number; words: { text: string; start: number; end: number }[] }
  | { type: 'result'; words: { text: string; start: number; end: number }[] }
  | { type: 'error'; message: string };

export const ENGINE_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/ort-wasm-simd-threaded.asyncify.wasm`;
export const ENGINE_CACHE = 'veyra-speech-engine';

env.allowLocalModels = false;
env.useBrowserCache = true;
// transformers.js would cache the engine by importing it from a blob: URL, which this site's security
// policy forbids for scripts. Instead the loader comes from this site and the binary is cached here.
env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: new URL(ortLoader, self.location.href).href, wasm: ENGINE_URL };

/** The engine binary, from this browser's cache or downloaded once (with progress). */
async function engineBinary(onBytes: (loaded: number, total: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open(ENGINE_CACHE);
  const hit = await cache.match(ENGINE_URL);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(ENGINE_URL, { mode: 'cors' });
  if (!res.ok || !res.body) throw new Error(`Failed to load the speech engine (HTTP ${res.status}).`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onBytes(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.length;
  }
  await cache.put(ENGINE_URL, new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }));
  return bytes.buffer;
}

const post = (m: TranscribeEvent) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loadedRepo: string | null = null;

self.onmessage = async (e: MessageEvent<TranscribeRequest>) => {
  const { audio, sampleRate, windows, repo, language, task } = e.data;
  try {
    if (loadedRepo !== repo) {
      const files = new Map<string, { loaded: number; total: number }>();
      const report = () => {
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        post({ type: 'download', loaded, total });
      };
      if (!env.backends.onnx.wasm!.wasmBinary)
        env.backends.onnx.wasm!.wasmBinary = await engineBinary((loaded, total) => {
          files.set('engine', { loaded, total });
          report();
        });
      asr = (await pipeline('automatic-speech-recognition', repo, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress' || !p.file) return;
          files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
          report();
        },
      })) as AutomaticSpeechRecognitionPipeline;
      loadedRepo = repo;
    }
    post({ type: 'ready' });
    const words: { text: string; start: number; end: number }[] = [];
    for (let i = 0; i < windows.length; i++) {
      const [s, end] = windows[i]!;
      const offset = s / sampleRate;
      const out = (await asr!(audio.subarray(s, end), {
        return_timestamps: 'word',
        ...(language ? { language } : {}),
        task,
      })) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
      const fresh = (out.chunks ?? []).map((c) => ({ text: c.text, start: offset + c.timestamp[0], end: offset + (c.timestamp[1] ?? c.timestamp[0]) }));
      words.push(...fresh);
      post({ type: 'progress', done: (i + 1) / windows.length, words: fresh });
    }
    post({ type: 'result', words });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
