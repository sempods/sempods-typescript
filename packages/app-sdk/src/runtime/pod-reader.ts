import type {
  FindOptions,
  Pod,
  QueryResult,
  ReadOptions,
} from '@sempods/client-sdk';
import type { BoundPod, BoundRead, ViewAccess } from './view.js';
import { waitFor } from './wait.js';
import { combineSignals } from './signals.js';
import type { Admission } from './admission.js';
import { admissionPriority, noticeAdmission } from './admission-notice.js';

type PodReadOptions = ReadOptions & { readonly priority?: 'current' };

/**
 * Internal: what a `BoundPod` reads through and when its reads stop. The
 * runtime's `bindPod` and the memory Pod of `@sempods/app-sdk/testing` give
 * their own facts; the read rules are this module's alone, so the two never
 * drift apart.
 */
export interface PodReaderSource {
  readonly key: string;
  readonly podUrl: string;
  /** The client; its dispatch guard should be `readable`. */
  readonly pod: Pod;
  /** Whether the handle still stands for its connection and authorization. */
  current(): boolean;
  /** Whether a read may be sent now. */
  readable(): boolean;
  /** Increases when running reads become obsolete (changed grants). */
  revision(): number;
  /** Signals that stop every read of the handle, asked at each read. */
  stops(): readonly AbortSignal[];
  /** Notifies about changes to the facts above. */
  subscribe(listener: () => void): () => void;
  readonly admission?: Admission | undefined;
}

/**
 * Internal: a `BoundPod` over `source`. A read stopped by its caller is
 * `cancelled`; one whose handle stopped reading or whose grants changed
 * meanwhile is `invalidated`. With `admission` (`podReadLimit`) a read waits
 * for a slot, which it holds until its request settles.
 */
export function createPodReader(source: PodReaderSource): BoundPod {
  const { pod, readable, admission } = source;
  const invalidated = { kind: 'invalidated' } as const;
  let snapshot: Pick<ViewAccess, 'current' | 'read' | 'revision'> | undefined;
  function getSnapshot() {
    const next = {
      current: source.current(),
      read: readable(),
      revision: source.revision(),
    };
    if (
      !snapshot ||
      snapshot.current !== next.current ||
      snapshot.read !== next.read ||
      snapshot.revision !== next.revision
    )
      snapshot = Object.freeze(next);
    return snapshot;
  }
  async function read<T>(
    action: (options: ReadOptions) => Promise<QueryResult<T>>,
    options?: PodReadOptions,
  ): Promise<BoundRead<QueryResult<T>>> {
    const caller = options?.signal;
    if (caller?.aborted) return { kind: 'cancelled' };
    if (!readable()) return { kind: 'invalidated' };
    const revision = source.revision();
    const combined = combineSignals(...source.stops(), caller);
    const { signal } = combined;
    const stopped = () =>
      caller?.aborted ? ({ kind: 'cancelled' } as const) : invalidated;
    try {
      // The read's own `priority` holds for its whole wait; a loader's (by
      // its signal) is asked again whenever the next read is chosen.
      const priority =
        options?.priority === 'current'
          ? () => true
          : (admissionPriority(caller) ?? (() => false));
      // Waiting for a slot is not a request: a read that stops while it
      // waits leaves the queue and is never sent.
      const release = admission
        ? await admission.acquire(source.podUrl, priority, signal, () =>
            noticeAdmission(caller, 'queued'),
          )
        : undefined;
      if (admission && !release) return stopped();
      if (signal.aborted || !readable() || revision !== source.revision()) {
        release?.();
        return stopped();
      }
      noticeAdmission(caller, 'admitted');
      let request: Promise<QueryResult<T>>;
      try {
        request = action({ signal });
      } catch (error) {
        release?.();
        throw error;
      }
      // The slot belongs to the request until it settles, also when this
      // caller stops waiting first (an abort-ignoring transport).
      if (release) request.then(release, release);
      const result = await waitFor(request, signal);
      if (caller?.aborted) return { kind: 'cancelled' };
      if (
        !readable() ||
        revision !== source.revision() ||
        result.kind === 'stopped'
      )
        return invalidated;
      // Unlike Context reads, a Pod 403 is just this operation's refusal.
      return result;
    } catch (error) {
      if (caller?.aborted) return { kind: 'cancelled' };
      if (!readable() || revision !== source.revision()) return invalidated;
      throw error;
    } finally {
      combined.dispose();
    }
  }
  return Object.freeze({
    key: source.key,
    podUrl: source.podUrl,
    getSnapshot,
    subscribe(listener) {
      let last = getSnapshot();
      return source.subscribe(() => {
        const next = getSnapshot();
        if (last !== next) {
          last = next;
          listener();
        }
      });
    },
    sparql: Object.freeze({
      select: (query, options) =>
        read((o) => pod.sparql.select(query, o), options),
      construct: (query, options) =>
        read((o) => pod.sparql.construct(query, o), options),
    }),
    find: (text, options) =>
      read((o) => pod.find(text, { ...findOptions(options), ...o }), options),
    findFlat: (text, options) =>
      read(
        (o) => pod.findFlat(text, { ...findOptions(options), ...o }),
        options,
      ),
  } satisfies BoundPod);
}

/**
 * The search, without this binding's own `priority` and `signal`: members
 * pass as given, so an omitted `contexts` stays omitted and `[]` stays `[]`,
 * and a new `FindOptions` member needs no change here.
 */
function findOptions(
  options: (FindOptions & { readonly priority?: 'current' }) | undefined,
): FindOptions {
  const search: Record<string, unknown> = { ...options };
  delete search['priority'];
  delete search['signal'];
  return search as FindOptions;
}
