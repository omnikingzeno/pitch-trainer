import { describe, expect, it } from 'vitest';
import { recycleGpuBuffers } from '../src/separation/gpuMemory';

const STORAGE = 0x80;
const MAP_READ = 1;

/** A stand-in GPU that notices when work uses memory that is already gone. */
function fakeGpu() {
  const alive = new Set<object>();
  const log = { made: 0, waits: 0 };
  class GPUBuffer {
    mapState = 'unmapped';
    constructor(readonly size: number, readonly usage: number) {
      alive.add(this);
      log.made++;
    }
    destroy() {
      alive.delete(this);
    }
  }
  class GPUQueue {
    submit(work: Iterable<unknown>) {
      for (const buffer of work) if (!alive.has(buffer as object)) throw new Error('used while destroyed');
    }
    onSubmittedWorkDone() {
      log.waits++;
      return Promise.resolve();
    }
  }
  class GPUDevice {
    createBuffer(o: { size: number; usage: number; mappedAtCreation?: boolean }) {
      return new GPUBuffer(o.size, o.usage);
    }
  }
  const free = recycleGpuBuffers({ GPUBuffer, GPUQueue, GPUDevice } as never);
  return { alive, log, free, queue: new GPUQueue(), device: new GPUDevice() };
}

describe('recycleGpuBuffers', () => {
  it('keeps a destroyed buffer until the work that uses it is sent, then reuses it', () => {
    const { log, queue, device } = fakeGpu();
    const a = device.createBuffer({ size: 100, usage: STORAGE });
    a.destroy();
    expect(device.createBuffer({ size: 100, usage: STORAGE })).not.toBe(a); // still needed
    expect(() => queue.submit([a])).not.toThrow();
    expect(device.createBuffer({ size: 60, usage: STORAGE })).toBe(a);
    expect(log.made).toBe(2);
  });

  it('picks the closest size, and never one that is too small, far too big or of another kind', () => {
    const { queue, device } = fakeGpu();
    const [small, close, big, other] = [[50, STORAGE], [120, STORAGE], [300, STORAGE], [100, STORAGE | 4]].map(([size, usage]) => device.createBuffer({ size, usage }));
    for (const b of [small, big, close, other]) b.destroy();
    queue.submit([]);
    expect(device.createBuffer({ size: 100, usage: STORAGE })).toBe(close);
    expect(device.createBuffer({ size: 100, usage: STORAGE })).toBe(big);
    expect([small, other]).not.toContain(device.createBuffer({ size: 100, usage: STORAGE }));
    expect(device.createBuffer({ size: 10, usage: STORAGE })).not.toBe(small);
  });

  it('frees everything unused on request, but nothing in use', async () => {
    const { alive, log, free, queue, device } = fakeGpu();
    await free(); // nothing has run yet
    const [used, spare] = [1, 2].map(() => device.createBuffer({ size: 100, usage: STORAGE }));
    spare.destroy();
    queue.submit([spare, used]);
    await free();
    expect([...alive]).toEqual([used]);
    expect(log.waits).toBe(2);
  });

  it('does not reuse buffers that move data to the page', () => {
    const { alive, queue, device } = fakeGpu();
    const read = device.createBuffer({ size: 100, usage: MAP_READ | 8 });
    read.destroy();
    queue.submit([]);
    expect(alive.has(read)).toBe(false);
  });
});
