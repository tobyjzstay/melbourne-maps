/** State that must be one object per server process, not one per module copy. Under Turbopack, code
 *  started from instrumentation.ts and the route handlers load separate copies of a module (cases in
 *  tram-fixes.ts and tram-sweep.ts); globalThis is what both share.
 *
 *  The first copy to ask creates the value; later copies, including after an edit, get the same object.
 *  Put a version in the namespace and bump it when the stored shape changes, or new code adopts an old
 *  object missing its fields. */
export function processShared<T>(
  namespace: string,
  name: string,
  init: () => T,
): T {
  const root = globalThis as typeof globalThis & {
    __processShared?: Map<string, Map<string, unknown>>;
  };
  const namespaces = (root.__processShared ??= new Map());
  let store = namespaces.get(namespace);
  if (!store) namespaces.set(namespace, (store = new Map()));
  if (!store.has(name)) store.set(name, init());
  return store.get(name) as T;
}
