/** Downloads, checks, caches and runs the separation model (worker side). */
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { BINS, PART_SAMPLES, SPEC_FRAMES, type RunModel } from './demucs';
import { MODEL_BASE_URL, MODEL_BYTES, MODEL_OUTPUTS, MODEL_PIECES } from './modelManifest';

const CACHE_NAME = 'song-split-model-v1';

export type Backend = 'webgpu' | 'wasm';

/**
 * Half-precision input normalisation overflows on the GPU, so the model's
 * authors require these nodes of the first piece to stay on the CPU.
 */
const CPU_NODES = [
  '/ReduceMean', '/Sub', '/Pow', '/ReduceMean_1', '/Clip', '/Sqrt', '/Add', '/Div',
  '/ReduceMean_2', '/Sub_1', '/Pow_1', '/ReduceMean_3', '/Clip_1', '/Sqrt_1', '/Add_1', '/Div_1',
];

interface GpuAdapterLike {
  features: { has(name: string): boolean };
}

/** The GPU if it can run a half-precision model, otherwise the CPU. */
export async function preferredBackend(): Promise<Backend> {
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<GpuAdapterLike | null> } }).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  return adapter?.features.has('shader-f16') ? 'webgpu' : 'wasm';
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null; // storage blocked: download every time
  }
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Fetch through the cache, reporting bytes as they arrive. */
async function load(cache: Cache | null, url: string, onBytes: (n: number) => void, expectedSha?: string): Promise<ArrayBuffer> {
  const hit = await cache?.match(url);
  if (hit) {
    const data = await hit.arrayBuffer();
    onBytes(data.byteLength);
    return data;
  }
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onBytes(value.byteLength);
  }
  const data = await new Blob(chunks).arrayBuffer();
  if (expectedSha && (await sha256(data)) !== expectedSha) throw new Error('A downloaded model file was damaged. Please try again.');
  // Running out of storage only means downloading again next time.
  await cache?.put(url, new Response(data)).catch(() => undefined);
  return data;
}

export interface ModelFiles {
  wasm: ArrayBuffer;
  pieces: ArrayBuffer[];
}

export async function loadModelFiles(onProgress: (loaded: number, total: number) => void): Promise<ModelFiles> {
  const cache = await openCache();
  let loaded = 0;
  const count = (n: number) => onProgress(Math.min((loaded += n), MODEL_BYTES), MODEL_BYTES);
  const wasm = await load(cache, new URL(wasmUrl, self.location.href).href, () => {});
  const pieces: ArrayBuffer[] = new Array(MODEL_PIECES.length);
  let next = 0;
  const lane = async () => {
    while (next < MODEL_PIECES.length) {
      const i = next++;
      pieces[i] = await load(cache, MODEL_BASE_URL + MODEL_PIECES[i].file, count, MODEL_PIECES[i].sha256);
    }
  };
  await Promise.all([lane(), lane(), lane(), lane()]);
  return { wasm, pieces };
}

export async function createRunner(files: ModelFiles, backend: Backend): Promise<{ run: RunModel; release(): Promise<void> }> {
  ort.env.wasm.wasmBinary = files.wasm;
  // Threads need cross-origin isolation, which GitHub Pages does not offer.
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
  ort.env.logLevel = 'error';

  const logSeverityLevel = 3; // errors only: it warns about the CPU nodes we ask for
  const sessions: ort.InferenceSession[] = [];
  for (const [i, data] of files.pieces.entries()) {
    sessions.push(
      await ort.InferenceSession.create(
        new Uint8Array(data),
        backend === 'webgpu'
          ? {
              logSeverityLevel,
              executionProviders: [i === 0 ? { name: 'webgpu', forceCpuNodeNames: CPU_NODES } : 'webgpu'],
              graphOptimizationLevel: 'all',
              preferredOutputLocation: 'gpu-buffer',
            }
          : { logSeverityLevel, executionProviders: ['wasm'] },
      ),
    );
  }

  const lastUse = new Map<string, number>();
  MODEL_PIECES.forEach((p, i) => p.inputs.forEach((name) => lastUse.set(name, i)));
  const finals: string[] = Object.values(MODEL_OUTPUTS);

  const run: RunModel = async (mix, spec) => {
    const tensors = new Map<string, ort.Tensor>([
      ['mix', new ort.Tensor('float32', mix, [1, 2, PART_SAMPLES])],
      ['mag', new ort.Tensor('float32', spec, [1, 4, BINS, SPEC_FRAMES])],
    ]);
    for (const [i, piece] of MODEL_PIECES.entries()) {
      const feeds = Object.fromEntries(piece.inputs.map((name) => [name, tensors.get(name)!]));
      for (const [name, tensor] of Object.entries(await sessions[i].run(feeds))) tensors.set(name, tensor);
      // Free intermediate results as soon as no later piece needs them.
      for (const [name, tensor] of tensors) {
        if (finals.includes(name) || (lastUse.get(name) ?? -1) > i) continue;
        tensor.dispose();
        tensors.delete(name);
      }
    }
    const read = async (name: string) => {
      const tensor = tensors.get(name)!;
      const data = (await tensor.getData()) as Float32Array;
      tensor.dispose();
      return data;
    };
    return { freq: await read(MODEL_OUTPUTS.freq), time: await read(MODEL_OUTPUTS.time) };
  };
  return {
    run,
    release: async () => {
      for (const s of sessions) await s.release();
    },
  };
}
