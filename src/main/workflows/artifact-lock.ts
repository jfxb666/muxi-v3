let tail: Promise<void> = Promise.resolve();

/** Process-wide async mutex shared by artifact imports and garbage collection. */
export async function withWorkflowArtifactLock<T>(operation: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>(resolve => { release = resolve; });
  const previous = tail;
  tail = previous.then(() => next, () => next);
  await previous;
  try { return await operation(); } finally { release(); }
}
