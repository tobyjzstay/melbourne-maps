/** State that has to be ONE object per server process, not one per module copy.
 *
 *  Under Turbopack the code started from instrumentation.ts and the route handlers load SEPARATE copies
 *  of the same module, so anything at module scope exists twice and each half of the server sees only
 *  its own (the measured cases are written up in tram-fixes.ts and tram-sweep.ts). globalThis is the
 *  one thing both copies share, so state that must be common lives there, under a namespace.
 *
 *  The first copy to ask creates the value; every later copy — including one evaluated after an edit —
 *  gets that same object back. Put a version in the namespace and bump it when the SHAPE of what is
 *  stored changes, or new code will adopt an old object that lacks the fields it expects. */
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
