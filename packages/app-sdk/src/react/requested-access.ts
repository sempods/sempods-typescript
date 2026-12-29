import type { SdkFailure } from '@sempods/client-sdk';
import type { AppSnapshot } from '../authoring/app.js';

/**
 * Internal: whether `failure` answers this start's request for named access
 * and needs words of its own (`controls.accessUnconfirmed`). A Pod that can
 * offer none of it says so without a reason, and whoever is still signed in
 * did not fail to sign in. What the provider needs first, or that it is
 * unavailable, keeps the usual text.
 */
export function accessUnconfirmed(
  { startup, connections }: Pick<AppSnapshot, 'startup' | 'connections'>,
  connectionId: string | null | undefined,
  failure: SdkFailure | undefined,
): boolean {
  if (
    !startup?.requestedAccess ||
    !connectionId ||
    startup.attemptConnectionId !== connectionId
  )
    return false;
  const problem = failure?.code === 'oauth' ? failure.problem : undefined;
  if (problem === 'consent-required') return true;
  if (
    problem === 'login-required' ||
    problem === 'interaction-required' ||
    problem === 'provider-unavailable'
  )
    return false;
  const session = connections.find((c) => c.id === connectionId)?.session.kind;
  return session === 'active' || session === 'renewing';
}
