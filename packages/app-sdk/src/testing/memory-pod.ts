import { anonymous, createPod } from '@sempods/client-sdk';
import type { BoundPod } from '../runtime/view.js';
import type { BrowserRuntimeOptions } from '../runtime/types.js';
import { createAdmission } from '../runtime/admission.js';
import { createPodReader } from '../runtime/pod-reader.js';

/**
 * Answers one query, as the Pod's SPARQL endpoint would. `accept` is
 * `application/sparql-results+json` for SELECT and `application/ld+json` for
 * CONSTRUCT: return the answer serialized in it. Return a `Response` to answer
 * as the Pod would otherwise, for example `403` (a refusal) or `503` (a
 * transient failure); a thrown error is a request that got no answer.
 * `signal` aborts when the read stops.
 */
export type MemoryQuery = (request: {
  readonly query: string;
  readonly accept: string;
  readonly signal: AbortSignal;
}) => string | Response | Promise<string | Response>;

export interface MemoryPodOptions {
  /** The Pod's canonical URL; default `https://pod.example/memory`. */
  readonly podUrl?: string;
  /** Answers each SELECT and CONSTRUCT; see `MemoryQuery`. */
  readonly query: MemoryQuery;
  /**
   * Milliseconds before each answer, or a function giving them per read,
   * for spinners and ordering; a read that stops meanwhile sends nothing to
   * `query`. Default 0.
   */
  readonly latency?: number | (() => number);
  /** Bounds reads in flight, with the runtime's own admission and `priority`. */
  readonly podReadLimit?: BrowserRuntimeOptions['podReadLimit'];
}

/**
 * A `BoundPod` over an in-memory store, for demo modes and tests: reads,
 * cancellation, invalidation, `priority` and `podReadLimit` behave as the
 * runtime's `bindPod`, and answers are decoded by the real client. It reads
 * no other Pod and needs no sign-in; it has no Context reads or writes.
 */
export interface MemoryPod extends BoundPod {
  /**
   * The grants changed: `revision` increases, and running and waiting reads
   * end `invalidated`, as after a renewal with other grants.
   */
  changeGrants(): void;
  /**
   * Read access lost (`false`) or back (`true`); losing it ends running and
   * waiting reads `invalidated`.
   */
  setReadable(readable: boolean): void;
  /**
   * The handle no longer stands for its connection (sign-out, another
   * session), for good: every read ends and later reads are `invalidated`.
   */
  retire(): void;
}

const SPARQL = '/_system/sparql/query';

/**
 * An in-memory `BoundPod` (`@sempods/app-sdk/testing`). Bring the store:
 * `query` answers each query, for example with Oxigraph,
 * `store.query(query, { results_format: accept, use_default_graph_as_union: true })`,
 * which reads all graphs as a Pod does for a query without `GRAPH`. `find`
 * and `findFlat` are not emulated; they fail with `http` `501`.
 */
export function createMemoryPod(options: MemoryPodOptions): MemoryPod {
  const admission = createAdmission(options.podReadLimit);
  let current = true;
  let readable = true;
  let revision = 0;
  let reads = new AbortController();
  const lifetime = new AbortController();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners])
      try {
        listener();
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
  };
  const stop = () => {
    reads.abort();
    reads = new AbortController();
  };
  const pod = createPod(options.podUrl ?? 'https://pod.example/memory', {
    auth: anonymous(),
    beforeDispatch: () => current && readable,
    async fetch(url, init) {
      const signal = init?.signal ?? new AbortController().signal;
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (new URL(url).pathname.endsWith(SPARQL) && init?.method === 'POST') {
        const wait =
          typeof options.latency === 'function'
            ? options.latency()
            : (options.latency ?? 0);
        if (wait > 0) await delay(wait, signal);
        const answer = await options.query({
          query: String(init.body),
          accept,
          signal,
        });
        return typeof answer === 'string'
          ? new Response(answer, { headers: { 'content-type': accept } })
          : answer;
      }
      return new Response(null, { status: 501 });
    },
  });
  const reader = createPodReader({
    key: `memory:${pod.podUrl}:${++instances}`,
    podUrl: pod.podUrl,
    pod,
    current: () => current,
    readable: () => current && readable,
    revision: () => revision,
    stops: () => [reads.signal, lifetime.signal],
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    admission,
  });
  return Object.freeze({
    ...reader,
    changeGrants() {
      if (!current) return;
      revision++;
      stop();
      notify();
    },
    setReadable(next: boolean) {
      if (!current || readable === next) return;
      readable = next;
      if (!next) stop();
      notify();
    },
    retire() {
      if (!current) return;
      current = false;
      lifetime.abort();
      notify();
    },
  });
}
let instances = 0;

/** Waits `ms`, or rejects with the abort reason once `signal` aborts. */
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
