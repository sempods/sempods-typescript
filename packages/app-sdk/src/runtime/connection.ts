import { RuntimeError } from './errors.js';
import type {
  AuthCredential,
  CatalogueResult,
  Pod,
  PodAuth,
} from '@sempods/client-sdk';
import type {
  PodDiscovery,
  OAuthClient,
  ExchangeResult,
} from '@sempods/client-sdk/oauth';
import type { SessionRecord } from '../sessions/records.js';
import type { Connection } from './types.js';
import type { BoundPod, BoundView } from './view.js';

export interface Entry {
  /** Absent until a sign-in, restoration or saved record discovered the Pod. */
  pod?: PodDiscovery;
  /** Absent until a sign-in resolved the client, like `pod`. */
  client?: OAuthClient;
  /**
   * Requests are sent without a credential (`signIn: 'optional'` or `'none'`,
   * no session). Set only with a live lifetime of its own generation.
   */
  anonymous?: true;
  view: Connection;
  generation: string;
  lifetime: AbortController;
  reads: AbortController;
  podReads: AbortController;
  podEpoch: number;
  auth: PodAuth;
  credentials?: ExchangeResult;
  credential?: AuthCredential;
  revision: string | null;
  /**
   * The Context chosen while no later start lists this Pod (`pageOnly`):
   * remembered only once a sign-in saves a record for it.
   */
  chosen?: string;
  persistence: Promise<void>;
  epoch: number;
  selectedVersion: number;
  bound?: BoundView;
  boundPod?: BoundPod;
  /** Views of explicit Contexts, by Context IRI, for this authorization lifetime. */
  explicit?: Map<string, BoundView>;
  /** Write-observation identities of this authorization lifetime, by Context IRI. */
  observations?: Map<string, object>;
  /** Read-invalidation domains of explicit Context views, by Context IRI. */
  contextReads?: Map<string, { epoch: number; reads: AbortController }>;
  catalogue?: Promise<CatalogueResult>;
  revalidation?: Promise<void>;
  refresh?: Promise<boolean>;
  /** The refresh started ahead of expiry, which a still-valid credential need not wait for. */
  ahead?: Promise<boolean>;
  clientPod: Pod;
  /** `forget(id)` was asked; its record is deleted on every retry, also by `disconnect`. */
  forgetting?: true;
  /**
   * The latest sign-in this tab prepares: an earlier one stops once another
   * starts, and a session that ends while it waits does not stop it.
   */
  preparation?: object;
  /** The catalogue read a Context access recheck started (`recheckAccess`). */
  rechecking?: Promise<unknown>;
  /** Another reason to recheck arrived during that read: it runs once more. */
  recheckAgain?: 'renewing' | 'checking';
  /** The catalogue read, if it is one that does not renew (`load`). */
  checking?: Promise<CatalogueResult>;
  /** The record's `attemptEnded` marker as last seen (`noteAttempt`). */
  attemptEnded?: string | undefined;
  /** The session generation a page that left to re-authorize left from. */
  leftFrom?: string;
  /**
   * A sign-in attempt this connection saved on another tab's address (#372),
   * until this connection gives way to that tab's: a sign-out or forget here
   * puts the address back as it retires this connection, and reports a
   * failure so a retry can.
   */
  wroteOn?: { readonly id: string; readonly podUrl: string; revision: string };
  /**
   * A page that stayed, whose record could not be read: `retryRestore`
   * lists it again, keeping its view for that session generation.
   */
  relisting?: { readonly leftFrom?: string };
  /** The saved session a restoration could not reach yet; tried again on demand. */
  restorable?: Extract<SessionRecord, { kind: 'ready' }>;
  /**
   * A refresh whose answer was lost while offline, within the grace period:
   * its one resend waits for `online` or `retryRestore`. `pod` is absent when
   * the Pod could not be rediscovered at startup; `timer` ends it once the
   * grace period has passed.
   */
  lost?: {
    readonly generation: string;
    readonly sentAt: number;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly pod?: PodDiscovery;
  };
}

/** Whether the entry may dispatch now: with its credential, or without a token. */
export function sends(e: Entry): boolean {
  return e.anonymous === true || e.credential !== undefined;
}
/** The subject handles are keyed with: `null` while reading without a token. */
export function subjectOf(e: Entry): string | null {
  return e.credentials?.subject ?? null;
}

/** Credentials never follow a subject IRI or another pod's route. */
export function assertCredentialRecipient(
  podUrl: string,
  recipient: string,
): void {
  let pod: URL;
  let url: URL;
  try {
    pod = new URL(podUrl);
    url = new URL(recipient);
  } catch {
    throw new RuntimeError('configuration');
  }
  if (
    url.href !== recipient ||
    url.origin !== pod.origin ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith(pod.pathname.replace(/\/$/, '') + '/_system/')
  )
    throw new RuntimeError('configuration');
}
