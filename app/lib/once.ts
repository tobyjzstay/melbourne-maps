// Lazily build a value on first call, then return the cached result on every later call.
export function once<T>(factory: () => T): () => T {
  let value: T;
  let built = false;
  return () => {
    if (!built) {
      value = factory();
      built = true;
    }
    return value;
  };
}
