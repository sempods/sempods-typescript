import type { ContextAccess, PodDiscovery } from '@sempods/client-sdk/oauth';
import type { Entry } from './connection.js';

/**
 * Whether both lists name the same permissions on the same identifiers, in any
 * order. Each has one entry per identifier, as requests and reports do.
 */
export function sameAccess(
  a: readonly ContextAccess[],
  b: readonly ContextAccess[],
): boolean {
  const key = (list: readonly ContextAccess[]) =>
    list
      .map(({ identifier, actions }) =>
        [identifier, ...[...actions].sort()].join(' '),
      )
      .sort()
      .join('\n');
  return key(a) === key(b);
}

/**
 * Shows the grants the latest token answer reported. Without a report they are
 * unknown, so an earlier one goes. Publishes nothing itself.
 */
export function showGrants(
  e: Entry,
  reported: readonly ContextAccess[] | undefined,
) {
  const view: { -readonly [K in keyof Entry['view']]: Entry['view'][K] } = {
    ...e.view,
  };
  if (reported) view.reportedGrants = reported;
  else delete view.reportedGrants;
  e.view = view;
}

/**
 * Shows whether the Pod takes requests for named access, as its discovery just
 * said; returns whether that changed the view. Publishes nothing itself.
 */
export function showSupport(e: Entry, pod: PodDiscovery): boolean {
  const supportsNamedAccess = pod.supportsNamedAccess === true;
  if (e.view.supportsNamedAccess === supportsNamedAccess) return false;
  e.view = { ...e.view, supportsNamedAccess };
  return true;
}
