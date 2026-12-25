/**
 * Keeps the graphics memory of the separation model low.
 *
 * ONNX Runtime by default holds on to every buffer it has used, which adds up
 * to about 1.5 GB for this model although far less is in use at any time. Told
 * not to (`storageBufferCacheMode: 'disabled'`), it destroys buffers that work
 * not yet sent to the GPU still needs. So: let it destroy them, but really
 * recycle them once that work has been sent, and free them all between the
 * model's pieces.
 *
 * This changes the WebGPU classes themselves, so only use it in a worker that
 * does nothing else.
 */

interface BufferLike {
  readonly size: number;
  readonly usage: number;
  readonly mapState: string;
  destroy(): void;
}
interface QueueLike {
  submit(commands: Iterable<unknown>): void;
  onSubmittedWorkDone(): Promise<unknown>;
}
interface DeviceLike {
  createBuffer(options: { size: number; usage: number; mappedAtCreation?: boolean }): BufferLike;
}

export interface GpuClasses {
  GPUBuffer: { prototype: BufferLike };
  GPUQueue: { prototype: QueueLike };
  GPUDevice: { prototype: DeviceLike };
}

/** GPUBufferUsage.MAP_READ | MAP_WRITE: buffers that move data to and from the page. */
const MAPPABLE = 1 | 2;
/** A recycled buffer may be this many times larger than asked for. */
const MAX_OVERSIZE = 4;

/** Returns a function that frees all memory not in use. Call it when no model piece is running. */
export function recycleGpuBuffers(gpu: GpuClasses): () => Promise<void> {
  const { destroy } = gpu.GPUBuffer.prototype;
  const { submit } = gpu.GPUQueue.prototype;
  const { createBuffer } = gpu.GPUDevice.prototype;
  /** Given up, but perhaps needed by work that is still to be sent. */
  let released: BufferLike[] = [];
  let spare: BufferLike[] = [];
  let queue: QueueLike | null = null;

  gpu.GPUBuffer.prototype.destroy = function () {
    released.push(this);
  };
  gpu.GPUQueue.prototype.submit = function (commands) {
    queue = this;
    submit.call(this, commands);
    for (const b of released) {
      if (b.usage & MAPPABLE || b.mapState !== 'unmapped') destroy.call(b);
      else spare.push(b);
    }
    released = [];
  };
  gpu.GPUDevice.prototype.createBuffer = function (options) {
    if (!options.mappedAtCreation && !(options.usage & MAPPABLE)) {
      let best = -1;
      for (const [i, b] of spare.entries()) {
        const fits = b.usage === options.usage && b.size >= options.size && b.size <= options.size * MAX_OVERSIZE;
        if (fits && (best < 0 || b.size < spare[best].size)) best = i;
      }
      if (best >= 0) return spare.splice(best, 1)[0];
    }
    return createBuffer.call(this, options);
  };

  return async () => {
    if (!queue) return;
    await queue.onSubmittedWorkDone();
    for (const b of spare) destroy.call(b);
    spare = [];
    // Browsers only hand the memory back while handling a later request.
    submit.call(queue, []);
    await queue.onSubmittedWorkDone();
  };
}
