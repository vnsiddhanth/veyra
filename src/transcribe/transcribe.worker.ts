/// <reference lib="webworker" />
/**
 * On-device speech-to-text with Whisper (transformers.js + ONNX Runtime, WebAssembly). Receives 16 kHz
 * mono audio and the windows to read, answers with every word and its time. The model is downloaded
 * once from Hugging Face and kept in the browser's cache; audio never leaves this thread.
 */
import { pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { downloadTracker, ensureEngine } from '../ml/onnx-engine';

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

const post = (m: TranscribeEvent) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loadedRepo: string | null = null;

self.onmessage = async (e: MessageEvent<TranscribeRequest>) => {
  const { audio, sampleRate, windows, repo, language, task } = e.data;
  try {
    if (loadedRepo !== repo) {
      const track = downloadTracker((loaded, total) => post({ type: 'download', loaded, total }));
      await ensureEngine(track.engine);
      asr = (await pipeline('automatic-speech-recognition', repo, { dtype: 'q8', device: 'wasm', progress_callback: track.model })) as AutomaticSpeechRecognitionPipeline;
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
