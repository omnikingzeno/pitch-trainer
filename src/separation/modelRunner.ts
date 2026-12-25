/** Downloads, checks, caches and runs the separation models (worker side). */
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { freeNow } from './freeNow';
import { recycleGpuBuffers, type GpuClasses } from './gpuMemory';
import { BINS, PART_SAMPLES, SPEC_FRAMES, type RunModel } from './demucs';
import { MODEL_OUTPUTS, MODEL_PIECES, downloadBytes, type ModelDownload } from './modelManifest';
import { QUICK_BINS, QUICK_FRAMES, type RunQuickModel } from './spleeter';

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

async function download(url: string, onBytes: (n: number) => void, expectedSha?: string): Promise<ArrayBuffer> {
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
  return data;
}

const runtimeUrl = () => new URL(wasmUrl, self.location.href).href;

/** The downloaded files. They stay on disk and are read one at a time, to save memory. */
export interface ModelFiles {
  runtime(): Promise<ArrayBuffer>;
  model(i: number): Promise<ArrayBuffer>;
  /** Say that a file has been used, so that its memory can go. */
  release(data: ArrayBuffer): void;
}

/** Download whatever is not on this device yet. */
export async function loadModelFiles(model: ModelDownload, onProgress: (loaded: number, total: number) => void): Promise<ModelFiles> {
  const { files } = model;
  const total = downloadBytes(model);
  const urlOf = (i: number) => model.baseUrl + files[i].file;
  const cache = await openCache();
  /** Files the browser would not store. */
  const unsaved = new Map<string, ArrayBuffer>();
  let loaded = 0;
  const count = (n: number) => onProgress(Math.min((loaded += n), total), total);
  const fetchFile = async (url: string, bytes: number, onBytes: (n: number) => void, sha?: string) => {
    if (await cache?.match(url)) return onBytes(bytes);
    const data = await download(url, onBytes, sha);
    const saved = cache ? await cache.put(url, new Response(data)).then(() => true, () => false) : false;
    if (!saved) unsaved.set(url, data);
  };
  await fetchFile(runtimeUrl(), 0, () => {});
  let next = 0;
  const lane = async () => {
    while (next < files.length) {
      const i = next++;
      await fetchFile(urlOf(i), files[i].bytes, count, files[i].sha256);
    }
  };
  await Promise.all([lane(), lane(), lane(), lane()]);

  const read = async (url: string, sha?: string) =>
    unsaved.get(url) ?? (await (await cache?.match(url))?.arrayBuffer()) ?? (await download(url, () => {}, sha));
  const kept = new Set(unsaved.values());
  return {
    runtime: () => read(runtimeUrl()),
    model: (i) => read(urlOf(i), files[i].sha256),
    release: (data) => {
      if (!kept.has(data)) freeNow(data);
    },
  };
}

/** Get ONNX Runtime ready to start with the first model that is created. Returns what to call after that. */
async function startRuntime(files: ModelFiles): Promise<() => void> {
  const runtime = await files.runtime();
  ort.env.wasm.wasmBinary = runtime;
  // Threads need cross-origin isolation, which GitHub Pages does not offer.
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
  ort.env.logLevel = 'error';
  return () => {
    ort.env.wasm.wasmBinary = undefined; // only needed to start up
    files.release(runtime);
  };
}

/** Spleeter, always on the CPU: it is small enough, and that works on every device. */
export async function createQuickRunner(files: ModelFiles): Promise<{ run: RunQuickModel; release(): Promise<void> }> {
  const started = await startRuntime(files);
  const sessions: ort.InferenceSession[] = [];
  const release = async () => {
    for (const s of sessions.splice(0)) await s.release();
  };
  try {
    for (const i of [0, 1]) {
      const data = await files.model(i);
      sessions.push(await ort.InferenceSession.create(new Uint8Array(data), { logSeverityLevel: 3, executionProviders: ['wasm'] }));
      files.release(data);
      if (i === 0) started();
    }
  } catch (err) {
    await release().catch(() => undefined);
    throw err;
  }
  const run: RunQuickModel = async (magnitudes) => {
    const x = new ort.Tensor('float32', magnitudes, [2, 1, QUICK_FRAMES, QUICK_BINS]);
    const [voice, music] = [await sessions[0].run({ x }), await sessions[1].run({ x })];
    return { voice: voice.y.data as Float32Array, music: music.y.data as Float32Array };
  };
  return { run, release };
}

/** Frees graphics memory between the model's pieces; set up once, before the GPU is first used. */
let freeGpuMemory: (() => Promise<void>) | null = null;

/** HTDemucs. */
export async function createRunner(files: ModelFiles, backend: Backend): Promise<{ run: RunModel; release(): Promise<void> }> {
  if (backend === 'webgpu') freeGpuMemory ??= recycleGpuBuffers(self as unknown as GpuClasses);
  const started = await startRuntime(files);
  const logSeverityLevel = 3; // errors only: it warns about the CPU nodes we ask for
  const gpu = { name: 'webgpu', storageBufferCacheMode: 'disabled' } as const;
  const sessions: ort.InferenceSession[] = [];
  const release = async () => {
    for (const s of sessions.splice(0)) await s.release();
    if (backend === 'webgpu') await freeGpuMemory?.();
  };
  try {
    for (const i of MODEL_PIECES.keys()) {
      const data = await files.model(i);
      sessions.push(
        await ort.InferenceSession.create(
          new Uint8Array(data),
          backend === 'webgpu'
            ? {
                logSeverityLevel,
                executionProviders: [i === 0 ? { ...gpu, forceCpuNodeNames: CPU_NODES } : gpu],
                graphOptimizationLevel: 'all',
                preferredOutputLocation: 'gpu-buffer',
              }
            : { logSeverityLevel, executionProviders: ['wasm'] },
        ),
      );
      files.release(data);
      if (i === 0) started();
    }
  } catch (err) {
    await release().catch(() => undefined);
    throw err;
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
      if (backend === 'webgpu') await freeGpuMemory?.();
      const feeds = Object.fromEntries(piece.inputs.map((name) => [name, tensors.get(name)!]));
      for (const [name, tensor] of Object.entries(await sessions[i].run(feeds))) tensors.set(name, tensor);
      // Free intermediate results as soon as no later piece needs them.
      for (const [name, tensor] of tensors) {
        if (finals.includes(name) || (lastUse.get(name) ?? -1) > i) continue;
        tensor.dispose();
        tensors.delete(name);
      }
    }
    freeNow(mix.buffer, spec.buffer);
    const read = async (name: string) => {
      const tensor = tensors.get(name)!;
      const data = (await tensor.getData()) as Float32Array;
      tensor.dispose();
      return data;
    };
    return { freq: await read(MODEL_OUTPUTS.freq), time: await read(MODEL_OUTPUTS.time) };
  };
  return { run, release };
}
