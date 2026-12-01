import type { DispatchGuard, Pod } from '@sempods/client-sdk';
import { sends, subjectOf, type Entry } from './connection.js';
import { observePod } from './binding.js';
import type { Admission } from './admission.js';
import type { BoundPod } from './view.js';
import { createPodReader } from './pod-reader.js';

/** The production client remains the only protocol/renewal executor. */
export function bindPod(
  e: Entry,
  current: () => boolean,
  client: (guard: DispatchGuard) => Pod,
  subscribe: (listener: () => void) => () => void,
  admission?: Admission,
): BoundPod {
  const generation = e.generation;
  // `null` while reading without a token; a sign-in or sign-out replaces it.
  const subject = subjectOf(e);
  const valid = () =>
    current() && e.generation === generation && subjectOf(e) === subject;
  // Suspended without a credential, as while a lost renewal answer waits.
  const readable = () =>
    valid() && sends(e) && e.view.missingRequiredScopes.length === 0;
  const reader = createPodReader({
    key: JSON.stringify([e.view.id, subject, e.view.podUrl, generation]),
    podUrl: e.view.podUrl,
    pod: client(readable),
    current: valid,
    readable,
    revision: () => e.podEpoch,
    stops: () => [e.podReads.signal, e.lifetime.signal],
    subscribe,
    admission,
  });
  observePod(reader, e);
  return reader;
}
