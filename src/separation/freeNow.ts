/**
 * Hand back a large buffer's memory now instead of whenever the browser next
 * cleans up, by which time hundreds of megabytes can be waiting. The buffer
 * can't be used afterwards. Does nothing in browsers without `transfer`.
 */
export function freeNow(...buffers: ArrayBufferLike[]): void {
  for (const b of buffers) if (b instanceof ArrayBuffer && !b.detached) b.transfer?.(0);
}
