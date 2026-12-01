/**
 * Shared setup for on-device AI in workers (speech-to-text, background removal): transformers.js on
 * ONNX Runtime's WebAssembly build. Import this module only from workers.
 *
 * The runtime's small loader is served from this site. Its 27 MB binary is over the host's 25 MB file
 * limit, so it is fetched from jsDelivr at the exact installed version and kept in this browser's
 * cache, after which it works offline. transformers.js's own engine cache would import the loader from
 * a blob: URL, which this site's security policy forbids for scripts, so that cache is switched off.
 */
import { env } from '@huggingface/transformers';
import ortLoader from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';

export const ENGINE_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/ort-wasm-simd-threaded.asyncify.wasm`;
export const ENGINE_CACHE = 'veyra-speech-engine';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: new URL(ortLoader, self.location.href).href, wasm: ENGINE_URL };

/** Download (once) and install the engine binary. `onBytes` reports download progress. */
export async function ensureEngine(onBytes: (loaded: number, total: number) => void): Promise<void> {
  if (env.backends.onnx.wasm!.wasmBinary) return;
  const cache = await caches.open(ENGINE_CACHE);
  const hit = await cache.match(ENGINE_URL);
  if (hit) {
    env.backends.onnx.wasm!.wasmBinary = await hit.arrayBuffer();
    return;
  }
  const res = await fetch(ENGINE_URL, { mode: 'cors' });
  if (!res.ok || !res.body) throw new Error(`Failed to load the AI engine (HTTP ${res.status}).`);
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
  env.backends.onnx.wasm!.wasmBinary = bytes.buffer;
}

/** Sum per-file download progress into one figure. */
export function downloadTracker(post: (loaded: number, total: number) => void) {
  const files = new Map<string, { loaded: number; total: number }>();
  const report = () => {
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    post(loaded, total);
  };
  return {
    engine: (loaded: number, total: number) => {
      files.set('engine', { loaded, total });
      report();
    },
    model: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== 'progress' || !p.file) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
      report();
    },
  };
}
