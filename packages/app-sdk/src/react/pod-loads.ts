import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { QueryResult } from '@sempods/client-sdk';
import type { BoundPod, BoundRead } from '../runtime/view.js';
import {
  createLoader,
  shownData,
  type LoadState,
  type LoaderOptions,
} from '../authoring/load.js';
import { startupSettled, type AppSnapshot } from '../authoring/app.js';
import { useOptionalAppFacts } from './app.js';
import { useCommitted } from './hooks.js';

/** One read of a key, through the handle `usePodLoads` reads. */
export type PodKeyRead<T> = (
  pod: BoundPod,
  key: string,
  signal: AbortSignal,
) => Promise<BoundRead<QueryResult<T>>>;

export interface PodLoadsOptions {
  /** Keeps a key's last data while it reloads and after a failed refresh, as `usePodLoad`'s `retain`. */
  readonly retain?: boolean;
  /** Repeats a key's transient failure, as `usePodLoad`'s `retry`. */
  readonly retry?: { readonly transient: number } | undefined;
  /**
   * For the requested keys, as `usePodLoad`'s `priority`. A key no longer
   * requested reads at normal priority, in place.
   */
  readonly priority?: 'current' | undefined;
  /**
   * How many settled keys that are no longer requested stay kept; the ones
   * requested longest ago go first. A key whose read still runs is never
   * dropped, so dropping never aborts a read. Default 50.
   */
  readonly keep?: number;
}

/** What `usePodLoads` returns. */
export interface PodLoads<T> {
  /**
   * A key's state: requested keys are at least `loading`; a kept key keeps
   * its last state; any other key is `undefined`.
   */
  state(key: string): LoadState<T> | undefined;
  /** `shownData` of `state(key)`: ready data, or data kept while it reloads. */
  data(key: string): T | undefined;
  /**
   * Reads `key` again; without a key, every requested key whose read is not
   * running (a running read answers already). It reads refused keys too:
   * call it from an explicit retry, not on a timer.
   */
  reload(key?: string): void;
}

const DEFAULT_KEEP = 50;
const loading = Object.freeze({ kind: 'loading' as const });
const unavailable = Object.freeze({ kind: 'unavailable' as const });
const selectPod = (s: AppSnapshot) => s.pod;
const noPod = () => null;
const isProvided = () => true;

interface Entry<T> {
  readonly loader: ReturnType<typeof createLoader<T, BoundPod>>;
  requested: boolean;
  /** When the key was last requested, for dropping the oldest first. */
  seen: number;
}
/** The loaders of one handle; created and disposed by one effect. */
interface Store<T> {
  readonly pod: BoundPod;
  readonly entries: Map<string, Entry<T>>;
  /** The handle the loaders subscribe to: changes reach them after `drop`. */
  readonly handle: BoundPod;
  readonly options: LoaderOptions;
  version: number;
  tick: number;
  keep: number;
  readonly listeners: Set<() => void>;
  /** Set by `dispose`: an effect that runs again later must not use it. */
  disposed: boolean;
  dispose(): void;
}

/**
 * Keyed Pod loads, such as one `COUNT` per filter: one loader per key, with
 * the rules of `usePodLoad`. A key that is no longer requested keeps its
 * result and is not aborted (a cancelled query keeps running on the Pod); its
 * priority falls back to normal in place, and a returning key shows its last
 * state at once without reading again. Changed grants refresh the requested
 * keys (ready and failed ones, as `usePodLoad`) and drop the others, also
 * while they run, since their results belong to the old grants; lost read
 * access drops them too, and a dropped key is `undefined` until it is
 * requested again. A new handle starts every key fresh. The latest committed `read` is used, so an inline
 * callback never loops. There is no `cancel`: unmount disposes every loader.
 */
export function usePodLoads<T>(
  keys: readonly string[],
  read: PodKeyRead<T>,
  options?: PodLoadsOptions,
): PodLoads<T>;
/**
 * Keyed loads through an explicit handle, such as `runtime.bindPod(id)` or a
 * memory Pod: needs no `SempodsProvider`; `null` is `loading` until startup
 * settles, then (and without a provider) `unavailable`.
 */
export function usePodLoads<T>(
  pod: BoundPod | null,
  keys: readonly string[],
  read: PodKeyRead<T>,
  options?: PodLoadsOptions,
): PodLoads<T>;
export function usePodLoads<T>(
  first: readonly string[] | BoundPod | null,
  second: readonly string[] | PodKeyRead<T>,
  third?: PodKeyRead<T> | PodLoadsOptions,
  fourth?: PodLoadsOptions,
): PodLoads<T> {
  const explicit = !Array.isArray(first);
  const provided = useOptionalAppFacts(isProvided, false);
  if (!explicit && !provided) throw new Error('SempodsProvider is required.');
  const active = useOptionalAppFacts(explicit ? noPod : selectPod, null);
  const settled = useOptionalAppFacts(startupSettled, true);
  const pod = explicit ? (first as BoundPod | null) : active;
  const keys = (explicit ? second : first) as readonly string[];
  const read = (explicit ? third : second) as PodKeyRead<T>;
  const {
    retain = false,
    retry,
    priority,
    keep = DEFAULT_KEEP,
  } = ((explicit ? fourth : third) as PodLoadsOptions | undefined) ?? {};
  const latest = useCommitted(read);
  const wanted = [...new Set(keys)];
  const wantedKey = JSON.stringify(wanted);
  const requested = useRef(new Set<string>());
  // Read by each loader at each (re)load, as `usePodLoad`'s options.
  const loaderOptions = useRef<{ retain: boolean; retry: typeof retry }>({
    retain,
    retry,
  });
  const transient = retry?.transient;
  useInsertionEffect(() => {
    loaderOptions.current.retain = retain;
    loaderOptions.current.retry =
      transient === undefined ? undefined : { transient };
  }, [retain, transient]);

  const [store, setStore] = useState<Store<T> | null>(null);
  useEffect(() => {
    if (!pod) {
      setStore(null);
      return;
    }
    const next = createStore<T>(pod, loaderOptions.current);
    setStore(next);
    return () => next.dispose();
  }, [pod]);
  // A store whose effect was cleaned up (Activity, Fast Refresh, a quick
  // handle change) is gone even before its successor renders.
  const own = store && !store.disposed && store.pod === pod ? store : null;
  // A changed priority reaches waiting reads before descendants' effects.
  useInsertionEffect(() => {
    if (!own) return;
    for (const entry of own.entries.values())
      if (entry.requested) entry.loader.setPriority(priority);
  }, [own, priority]);

  useEffect(() => {
    if (!own || own.disposed) return;
    own.keep = Math.max(0, Math.trunc(keep) || 0);
    const now = new Set<string>(JSON.parse(wantedKey) as string[]);
    requested.current = now;
    const tick = ++own.tick;
    for (const [key, entry] of own.entries)
      if (!now.has(key) && entry.requested) {
        entry.requested = false;
        entry.loader.setPriority(undefined);
        // Withdrawn data is nothing to keep, and its loader would read for
        // a hidden key once access is back.
        if (entry.loader.getSnapshot().kind === 'unavailable') {
          entry.loader.dispose();
          own.entries.delete(key);
        }
      }
    for (const key of now) {
      const known = own.entries.get(key);
      if (known) {
        known.requested = true;
        known.seen = tick;
        known.loader.setPriority(priority);
        continue;
      }
      const loader = createLoader<T, BoundPod>(
        own.handle,
        (_handle, signal) => latest.current(own.pod, key, signal),
        own.options,
      );
      const entry: Entry<T> = { loader, requested: true, seen: tick };
      own.entries.set(key, entry);
      loader.subscribe(() => {
        own.version++;
        if (!entry.requested) drop(own);
        own.listeners.forEach((listener) => listener());
      });
      loader.setPriority(priority);
      void loader.reload();
    }
    drop(own);
    own.version++;
    own.listeners.forEach((listener) => listener());
  }, [own, wantedKey, priority, keep, latest]);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!own) return () => {};
      own.listeners.add(listener);
      return () => void own.listeners.delete(listener);
    },
    [own],
  );
  const version = () => own?.version ?? -1;
  useSyncExternalStore(subscribe, version, version);

  const empty = pod || !settled ? loading : unavailable;
  const state = (key: string): LoadState<T> | undefined => {
    const entry = own?.entries.get(key);
    if (entry) return entry.loader.getSnapshot();
    return wanted.includes(key) ? (own ? loading : empty) : undefined;
  };
  return {
    state,
    data: (key) => {
      const found = state(key);
      return found ? shownData(found) : undefined;
    },
    reload: (key) => {
      if (!own) return;
      if (key !== undefined) {
        void own.entries.get(key)?.loader.reload();
        return;
      }
      for (const name of requested.current) {
        const entry = own.entries.get(name);
        if (entry && entry.loader.getSnapshot().kind !== 'loading')
          void entry.loader.reload();
      }
    },
  };
}

function createStore<T>(pod: BoundPod, options: LoaderOptions): Store<T> {
  const fanOut = new Set<() => void>();
  let before = pod.getSnapshot();
  const store: Store<T> = {
    pod,
    entries: new Map(),
    // The loaders hear access changes from the store, after it dropped the
    // keys no longer requested: those never start a read for new grants.
    handle: Object.freeze({
      ...pod,
      subscribe(listener: () => void) {
        fanOut.add(listener);
        return () => void fanOut.delete(listener);
      },
    }),
    options,
    version: 0,
    tick: 0,
    keep: DEFAULT_KEEP,
    listeners: new Set(),
    disposed: false,
    dispose() {
      store.disposed = true;
      unsubscribe();
      for (const entry of store.entries.values()) entry.loader.dispose();
      store.entries.clear();
      fanOut.clear();
      store.listeners.clear();
    },
  };
  const unsubscribe = pod.subscribe(() => {
    const now = pod.getSnapshot();
    const changed =
      now.revision !== before.revision || !now.read || !now.current;
    // Keys no longer requested go on changed grants and lost access, and a
    // withdrawn one also when access is back: none reads for a hidden key.
    for (const [key, entry] of store.entries)
      if (
        !entry.requested &&
        (changed || entry.loader.getSnapshot().kind === 'unavailable')
      ) {
        entry.loader.dispose();
        store.entries.delete(key);
      }
    before = now;
    for (const listener of [...fanOut]) listener();
    store.version++;
    store.listeners.forEach((listener) => listener());
  });
  return store;
}

/** Drops settled keys no longer requested beyond `keep`, oldest first. */
function drop<T>(store: Store<T>) {
  const settled = [...store.entries]
    .filter(
      ([, entry]) =>
        !entry.requested && entry.loader.getSnapshot().kind !== 'loading',
    )
    .sort(([, a], [, b]) => a.seen - b.seen);
  for (const [key, entry] of settled.slice(
    0,
    Math.max(0, settled.length - store.keep),
  )) {
    entry.loader.dispose();
    store.entries.delete(key);
  }
}
