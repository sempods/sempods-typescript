import type {
  SdkFailure,
  CatalogueContext,
  CatalogueResult,
  Pod,
  PodOptions,
} from '@sempods/client-sdk';
import type { ClientIdentity, ContextAccess } from '@sempods/client-sdk/oauth';
import type { SessionLocks, SessionStore } from '../sessions/types.js';
import type { RuntimeProblem } from './errors.js';
import type { BoundPod, BoundRead, BoundView } from './view.js';

/**
 * Why an interactive authorization starts: `'sign-in'` may reuse this app's
 * existing grant; `'change-sharing'` asks the Pod to show its consent page.
 */
export type AuthorizationIntent = 'sign-in' | 'change-sharing';
/**
 * What an authorization asks the Pod for: the person's own choice (`intent`),
 * or `access` to Contexts the app names, never both. The Pod asks the person
 * about exactly that access and keeps every grant the app already has; the
 * person's own choice replaces them all.
 */
export type AuthorizationRequest =
  | { readonly intent?: AuthorizationIntent; readonly access?: never }
  | { readonly access: readonly ContextAccess[]; readonly intent?: never };
export type FeatureScopes = {
  readonly required?: readonly string[];
  readonly optional?: readonly string[];
};
export type SessionFact =
  /**
   * No session. A connection that was never signed in has no `problem`. A
   * remembered Pod, listed at startup after its session ended or the person
   * signed out (see `rememberPods`), keeps why: `disconnected` for a sign-out,
   * otherwise how the session ended, for example `expired` or
   * `invalid-client`. A Pod whose first sign-in failed had no session to end,
   * and records of SDK 0.7 or with a reason this SDK cannot read do not say
   * why, so they have none.
   * `beginAuthorization(id)` signs in again at the remembered address.
   */
  | { readonly kind: 'signed-out'; readonly problem?: RuntimeProblem }
  /**
   * A saved session is restored: its Pod's discovery (at most 15 seconds),
   * and, for a credential that is due, its renewal (a token request of at
   * most 20 seconds, resent once after a lost answer). Nothing is dispatched
   * meanwhile. It ends `active`, or `ended` (with `restorable` when only the
   * Pod or storage was unavailable).
   */
  | { readonly kind: 'restoring' }
  | { readonly kind: 'active' | 'renewing'; readonly subject: string }
  /**
   * The sign-in attempt is stored and the page is navigating to the Pod's
   * provider. No request of the earlier session is dispatched any more; the
   * connection's other facts (catalogue, selection, grants) stay as they were
   * for display until the page unloads. `subject` names the session a
   * re-authorization started from. Coming back without a callback, or with a
   * denial, resumes that session when it is still valid.
   */
  | { readonly kind: 'leaving'; readonly subject?: string }
  | {
      readonly kind: 'ended';
      readonly problem: RuntimeProblem;
      readonly failure?: SdkFailure;
      /**
       * `false` after an explicit disconnect could not persist its tombstone
       * (`problem: 'disconnected'`). The connection is blocked locally; retry
       * disconnect explicitly. Retained across UI remounts and pending retries,
       * not persisted across reloads. Absence makes no claim about persistence.
       */
      readonly saved?: false;
      /**
       * `problem: 'disconnected'` came from `forget(id)`: the connection is
       * being forgotten, or, with `saved: false`, forgetting could not be
       * saved. Retry with `forget(id)`; `disconnect(id)` then forgets too, so
       * the address is not kept against the person's choice.
       */
      readonly forget?: true;
      /**
       * The saved session is kept: restoring it failed only because its Pod
       * could not be reached (offline, `5xx`, `408`, `429`, or no answer to
       * its discovery within 15 seconds), or a renewal
       * lost its answer while the browser is offline (`problem: 'network'`).
       * The runtime restores it again when the browser comes back online, or
       * on `retryRestore(id)`. This is not a sign-out; offer a retry, not a
       * sign-in. After a lost renewal answer it lasts only for the
       * `refreshGracePeriod`; then the session ends as `interrupted`.
       */
      readonly restorable?: true;
    };
/**
 * Registry labels (`rdfs:label`, SPS-CTX-032) keyed by exact context IRI, read
 * in the background for the selected, validated Context and for readable
 * Contexts named in `loadContextLabels`. Display text only: absent while
 * unread, for contexts without a label and after a failed read; never an
 * identity or a grant.
 */
export type ContextLabels = Readonly<Record<string, string>>;
export type CatalogueFact =
  | { readonly kind: 'unknown' }
  | {
      readonly kind: 'loading';
      readonly contexts?: readonly CatalogueContext[];
      readonly labels?: ContextLabels;
    }
  | {
      readonly kind: 'ready';
      readonly contexts: readonly CatalogueContext[];
      readonly labels?: ContextLabels;
    }
  | {
      readonly kind: 'failed';
      readonly contexts?: readonly CatalogueContext[];
      readonly labels?: ContextLabels;
    };
export interface Connection {
  /**
   * Stable for the connection's saved record. The connection that
   * `signIn: 'optional'` or `'none'` lists for the default Pod without a
   * saved record (the `preset`, or the sole allowed Pod) has that Pod's
   * address as its ID; any other connection, also a saved address of the
   * same Pod, has an ID of its own.
   */
  readonly id: string;
  readonly podUrl: string;
  /** `null` only under `signIn: 'none'` without an `identity`. */
  readonly clientKind: ClientIdentity['kind'] | null;
  readonly session: SessionFact;
  /**
   * How this connection sends requests now:
   * - `session`: with its token (`active` or `renewing`).
   * - `anonymous`: without a credential (`signIn: 'optional'` or `'none'`).
   *   The Pod answers with its public Contexts only. The catalogue lists
   *   nothing as writable, so writes are never dispatched. The session is
   *   `signed-out`, or, after a session ended, `ended` without `restorable`.
   * - `null`: it sends nothing: restoring, leaving for a sign-in, restorable,
   *   signing out, or without a session under `signIn: 'required'`.
   *
   * Signing in, a session that ends and signing out change between these;
   * pending reads are invalidated and handles replaced. A request refused
   * with a token is never resent without one.
   */
  readonly reading: 'session' | 'anonymous' | null;
  readonly catalogue: CatalogueFact;
  readonly requestedScopes: readonly string[];
  readonly requiredScopes: readonly string[];
  readonly optionalScopes: readonly string[];
  readonly grantedScopes: readonly string[];
  readonly missingRequiredScopes: readonly string[];
  readonly selectedContext: string | null;
  /**
   * Whether the Pod takes requests for named access
   * (`beginAuthorization(id, { access })`), from its latest discovery in this
   * page. Absent while this page has not discovered it: unknown, so a request
   * may still be offered and finds out.
   */
  readonly supportsNamedAccess?: boolean;
  /**
   * All grants of this app for the person, as the Pod reported them with the
   * latest token answer in this page; `[]` says there are none. Absent means
   * unknown: the Pod reports none, a reload or another tab's renewal brought
   * the session here, or it ended. Every token answer replaces or clears it,
   * and it is never stored. It describes that moment only; the catalogue says
   * what the app can use now. Compare it with `grantsCover` of
   * `@sempods/client-sdk/oauth`.
   */
  readonly reportedGrants?: readonly ContextAccess[];
}
/** Startup interaction and storage outcomes are independent of restored connections. */
export interface StartupReport {
  /**
   * Present only after a completed callback. The callback selects no context; a
   * remembered choice may be reselected once the catalogue confirms it.
   */
  readonly connectionId?: string;
  /**
   * Present only after a failed or cancelled callback that matched a stored
   * attempt: the connection being signed in to. It stays listed. A first
   * sign-in ends with the cause when the provider answered with an error; a
   * re-authorization leaves its session in use (`resumed`).
   */
  readonly attemptConnectionId?: string;
  /**
   * The access that the answered authorization asked for
   * (`beginAuthorization(id, { access })`), one entry per identifier; also
   * after a cancelled or failed one. Absent for an ordinary sign-in and for a
   * callback that matched no attempt. It is what was asked, not what was
   * granted: `completed` also follows when the person approved only a part.
   * Compare it with the connection's `reportedGrants`.
   */
  readonly requestedAccess?: readonly ContextAccess[];
  /**
   * The cancelled or failed re-authorization of `attemptConnectionId`
   * left that connection's earlier session in use again
   * (`active` or `renewing`): not one that expired meanwhile, nor one only
   * `retryRestore` may restore (`ended` with `restorable`). It says
   * nothing about that session's permissions: the Pod may have removed or
   * narrowed them meanwhile, which the next renewal or Context check shows.
   * Absent when no session was kept, also for a callback that did not
   * consume its attempt (forged, unmatched or waited for too long). When the
   * Pod had approved the request but its code could not be exchanged, the
   * approval may have ended the session there (SPS-AUTH-082): the Context
   * catalogue is then read once first, and `resumed` is absent unless that
   * succeeds within 15 seconds.
   * Since 0.9.0 also for `failed`; before, only a denial kept the session.
   */
  readonly resumed?: true;
  /** The returning sign-in's outcome; `none` without a callback, even when startup fails. */
  readonly interaction: 'none' | 'completed' | 'cancelled' | 'failed';
  /**
   * `durable` when the session store opened, also beside the app's other
   * tabs, which share it; `busy` when another tab holds the lease alone (a
   * store without `watch`, or a tab of an SDK before 0.9.0); `unavailable`
   * without durable storage or Web Locks, and when startup stopped before
   * opening the store: with `problem: 'configuration'`, the page is not on
   * the origin of the identity's `redirectUri`.
   */
  readonly storage: 'durable' | 'unavailable' | 'busy';
  /**
   * Present only when the silent first sign-in (`firstSignIn: 'silent'`)
   * came back without a session because the Pod needs the person first:
   * not signed in there, consent missing, or another step. This is no
   * failure (`interaction` stays `none`): `connectionId` is the default Pod's
   * connection, signed out as one never signed in to, and signing in is one
   * click as usual. `providerLink` is the Pod's own link for that step (its
   * `error_uri`), only on its issuer's origin; the Pod's free text is never
   * kept.
   */
  readonly firstSignIn?: {
    readonly connectionId: string;
    readonly problem:
      'login-required' | 'consent-required' | 'interaction-required';
    readonly providerLink?: string;
  };
  readonly problem?: RuntimeProblem;
  readonly failure?: SdkFailure;
  readonly unreadable: readonly {
    readonly id: string | null;
    readonly problem: 'corrupt' | 'unsupported';
  }[];
}
export type DisconnectResult = {
  readonly kind: 'disconnected' | 'blocked-locally';
};
/** Optional advanced composition seam; ordinary applications use the production client. */
export type PodFactory = (url: string, options: PodOptions) => Pod;
/**
 * A UI default for one known Pod, not an allowed-Pod policy.
 * Construction rejects an invalid podUrl with SdkError (invalid-pod-url),
 * or an invalid contextIri with RuntimeError (configuration), before I/O.
 */
export interface PodPreset {
  readonly podUrl: string;
  /** Exact canonical context of this Pod; no fallback to another context. */
  readonly contextIri?: string;
}
export interface BrowserRuntimeOptions {
  /** Stable for this runtime lifetime; scopes remain runtime-wide. */
  readonly preset?: PodPreset;
  /**
   * Opt-in restriction to exact canonical Pod URLs. Omit for unrestricted use;
   * an empty list, duplicates or a preset outside the list are configuration
   * errors. Invalid URLs use the client's invalid-pod-url error. Copied/frozen
   * at construction, before I/O; never changes the identity/storage namespace.
   * A single allowed Pod is also the default for connect() without a preset.
   * Foreign stored records remain untouched and absent from snapshots. A
   * foreign callback fails with configuration, without discovery/token exchange;
   * its URL is scrubbed but its stored attempt is not consumed or deleted.
   * This app policy does not replace server-side authorization.
   */
  readonly allowedPods?: readonly string[];
  /**
   * What the app needs (default `required`):
   * - `required`: a connection reads only with a session; without one the
   *   app shows a sign-in screen.
   * - `optional`: a connection without a session reads the Pod's public
   *   Contexts without a token (`Connection.reading: 'anonymous'`). Startup
   *   connects the default Pod (the `preset`, or the sole allowed Pod), and
   *   `connect(url)` adds further Pods without discovery or sign-in, each
   *   remembered under `rememberPods`. Signing in to one is offered, never
   *   demanded. A session that ends, or signing out, returns
   *   to reading without a token. `scopes.required` is a configuration
   *   error; `public-read` is added to the optional scopes, so signing in
   *   does not hide the public Contexts.
   * - `none`: only an anonymous connection to the default Pod, which is
   *   required. No session store or Web Lock is used, so several tabs work.
   *   `beginAuthorization`, `disconnect` and `forget` reject with
   *   `configuration`, and so do any `scopes`. `identity` may be omitted.
   */
  readonly signIn?: 'required' | 'optional' | 'none';
  /** Required unless `signIn: 'none'`; missing, construction throws RuntimeError (configuration). */
  readonly identity?: ClientIdentity;
  /**
   * Where the app returns after a sign-in: a same-origin path with optional
   * query and hash (default `/`), never the callback path, `//` or OAuth
   * response parameters. A string is checked when the runtime is created. A
   * function, such as `() => location.pathname + location.search + location.hash`,
   * is called each time a sign-in or re-authorization starts, so a deep link
   * reached by in-app navigation survives the sign-in; an unsafe result rejects
   * that start with a `configuration` error before any request. A callback
   * without a matching attempt returns to the string, or to `/` for a function.
   */
  readonly returnTo?: string | (() => string);
  readonly scopes?: FeatureScopes;
  readonly development?: 'loopback-http';
  readonly fetch?: PodOptions['fetch'];
  /** Defaults to createPod. Overrides must preserve the client request and outcome contract. */
  readonly podFactory?: PodFactory;
  readonly location?: () => string;
  /**
   * Leaves for a Pod's sign-in (default `window.location.assign`). `signal`
   * aborts when the page stays instead (`cancelAuthorization`), which first
   * calls `window.stop()` to stop a navigation of this document still
   * loading; that also stops the page's other loads in flight. A navigation
   * that does not go through this document (a host-managed sign-in) cancels
   * on `signal` and returns exactly `'signal'`: the page then stays without
   * `window.stop()`, also when it calls `cancelAuthorization` before it
   * returns. Any other return value is ignored.
   */
  readonly navigate?: (
    url: string,
    options: { readonly signal: AbortSignal },
  ) => unknown;
  readonly replaceUrl?: (url: string) => void;
  /**
   * Advanced/test storage adapters; omitted adapters use IndexedDB with a
   * `BroadcastChannel` and Web Locks. Several tabs share their sessions only
   * with a store that has `watch`; `locks` must also make a request without
   * `ifAvailable` wait for a held lock, until its `signal` aborts.
   */
  readonly openStore?: (namespace: string) => Promise<SessionStore>;
  readonly locks?: SessionLocks | null;
  /**
   * Remembers each connection's last chosen context for the next start; it is
   * reselected only while still readable. A context of a Pod listed in this
   * page only (see `connect`) is not stored, as its IRI contains the address.
   * The app controller also keeps the connection the app last worked with
   * here, preferred at the next start. Defaults to localStorage; `null`
   * disables remembering.
   */
  readonly preferences?: PreferenceStorage | null;
  /**
   * Whether a Pod address outlives its session (default `true`). Signing out
   * (`disconnect`) or a session that ends (a refused renewal, an expired
   * token) then keeps the address on this device, without token or
   * verifier, and the next start lists the connection as `signed-out`, so
   * signing in again is one action. `forget(id)` deletes it. Under
   * `signIn: 'optional'`, a Pod added with `connect(url)` and read without a
   * token is remembered the same way, without a sign-in.
   *
   * `false` forgets the address and the remembered Context on sign-out and
   * session end, for shared devices or privacy-sensitive apps: a signed-out
   * connection leaves the snapshot, an ended one stays listed only until the
   * page unloads, a Pod read without a token is listed in this page only,
   * and startup deletes addresses an earlier start remembered.
   */
  readonly rememberPods?: boolean;
  /**
   * How a first sign-in starts (default `click`): with the person's click on
   * the sign-in screen.
   *
   * `silent` is for a deployed `did:web` app in front of one Pod (a
   * `preset`, or a single `allowedPods` entry) where people usually have a
   * session at that Pod already (single sign-on). When nothing is stored
   * for this app on the device (no session, no remembered Pod, also none
   * that `allowedPods` excludes now; the address of a Pod other than the
   * default one, only read without a token, does not count), `initialize()`
   * connects the
   * default Pod and navigates to its provider once with `prompt=none`
   * instead of resolving: signed in there with a grant for this app, the
   * person returns signed in without a click. Otherwise the Pod answers
   * `login_required`, `consent_required` or `interaction_required`; that is
   * no failure: the connection is signed out as one never signed in to,
   * nothing is remembered, and `StartupReport.firstSignIn` says why, with
   * the Pod's link for it. Any other answer fails like a sign-in.
   *
   * It is tried at most once per tab (`tabStorage`), never again in a loop,
   * also after a sign-out, a reload or coming back without an answer; a
   * tab that started with something stored, or returned from a sign-in,
   * never tries. A new tab with nothing stored tries again: signing out of
   * the app does not sign out of the Pod. A preparation that fails (an unreachable Pod) leaves the person
   * signed out, without an error. Without a `did:web` identity (a Pod
   * never grants a dynamically registered client silently, SPS-AUTH-040,
   * and `signIn: 'none'` has none) or a default Pod, `silent` is a
   * configuration error.
   */
  readonly firstSignIn?: 'click' | 'silent';
  /**
   * Advanced/test: what this tab keeps for itself. `firstSignIn: 'silent'`
   * notes there that it tried, and each connection's Context choice and the
   * last active connection are kept there too, so a reload reselects this
   * tab's choices rather than another tab's (0.9.0). Defaults to
   * `sessionStorage`; `null`, or a storage that cannot be read or written,
   * never signs in silently, so it can never loop, and keeps Context choices
   * only in `preferences`.
   */
  readonly tabStorage?: PreferenceStorage | null;
  /**
   * The Pod's refresh rotation grace period in milliseconds (default
   * `60_000`, the sempods server's default). When the answer to a renewal
   * is lost (no connection, a timeout after 20 seconds, a cut-off body, or an
   * answer that is neither a token response nor an OAuth error, such as a
   * `5xx` or `429`), or a page left during one, the refresh token is sent once more
   * while it was first sent less than this long ago; offline, the session is
   * `restorable` until then. Beyond it, or when the resend loses its answer
   * too, the session ends as `interrupted` and the address is kept. A Pod
   * without a grace period refuses the resend, which ends the session as
   * before. `0` never resends. A negative or non-finite value is a
   * configuration error.
   */
  readonly refreshGracePeriod?: number;
  /**
   * Opt-in bound for explicit Pod reads (`BoundPod.sparql.select`,
   * `construct`, `find` and `findFlat`, also through `usePodLoad` and `createViewLoader`). Omit it
   * and every read starts at once, as before. `perPod` counts the reads in
   * flight to one Pod URL, across its connections and authorization
   * generations; `total` counts them across all Pods. A read beyond a limit
   * waits; waiting Pods take turns, and a read with `priority: 'current'` goes
   * first. After three priority reads in a row on a Pod, its waiting normal
   * read is next on that Pod; after three across all Pods, a waiting normal
   * read of any Pod that is below its limit is next. A loader's priority
   * (`usePodLoad`'s `priority`, `setPriority`) changes its waiting reads in
   * place: they keep their arrival order and are sent once.
   *
   * A slot is held until the request settles, also after the caller stopped
   * waiting (cancelled, or invalidated by a changed grant or a sign-out): a
   * transport that ignores the abort keeps its slot until it answers or
   * fails, and one that never settles keeps it. A waiting read that is
   * cancelled or invalidated leaves the queue at once and is never sent; a
   * loader restarted while its read only waits keeps its recovery retry. The
   * one resend after a Bearer `401` stays in the read's slot; the credential
   * renewal it may wait for is not a Pod read and is not counted. Context
   * reads (`BoundView`), discovery, catalogue, labels and writes are not
   * counted. Each value is a positive integer; anything else is a
   * configuration error.
   */
  readonly podReadLimit?: {
    readonly total?: number;
    readonly perPod?: number;
  };
}
/** Minimal synchronous key-value storage with the shape of `localStorage`. */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export interface BrowserRuntime {
  /** Validated, frozen copy of the configured default; never a grant. */
  readonly preset?: PodPreset;
  /** Frozen exact Pod restriction, or undefined for unrestricted use. */
  readonly allowedPods?: readonly string[];
  /** The configured `signIn` mode. */
  readonly signIn: 'required' | 'optional' | 'none';
  /**
   * Under `signIn: 'none'` no session store is opened: the report has
   * `storage: 'unavailable'` and `interaction: 'none'`, and that is no failure.
   */
  initialize(): Promise<StartupReport>;
  getSnapshot(): readonly Connection[];
  /** Listener exceptions are reported asynchronously and never interrupt session transitions. */
  subscribe(listener: () => void): () => void;
  /**
   * Omit the URL to use the preset or sole allowed Pod. Connections at the
   * same exact Pod URL are reused (prefer a session over an address) after
   * any pending disconnect settles. Waiting rejects with RuntimeError (storage)
   * if retirement fails, or (disconnected) if this runtime was disposed.
   * Concurrent same-URL connects share discovery; connecting never starts login.
   * Outside-list URLs reject with RuntimeError (configuration) before discovery.
   * A discovery that has not answered after 15 seconds rejects with
   * RuntimeError (network). Never waits for another connection's restoration.
   * Under `signIn: 'optional'` or `'none'` it neither discovers the Pod nor
   * resolves a client: the connection reads without a token at once, and a
   * sign-in discovers the Pod itself. An invalid address rejects with
   * SdkError (invalid-pod-url). Under `'none'` only the default Pod connects.
   * Under `'optional'` and `rememberPods`, the address of a Pod other than
   * the default one is saved, so the next start and the app's other tabs
   * list it too, until `forget(id)`; a write that fails, or another tab
   * that holds that Pod's lock for more than three seconds, lists it in this
   * page only, until another tab saves a record for the Pod: that record's
   * connection replaces it then, and its handles are no longer current.
   */
  connect(url?: string): Promise<Connection>;
  /**
   * Prepares a sign-in (discovery, client resolution, the stored attempt)
   * while the current session keeps working, then navigates to the Pod's
   * provider. A discovery that has not answered after 15 seconds rejects
   * with RuntimeError (network), and a sign-out or dispose meanwhile with
   * RuntimeError (disconnected); neither resets the connection. A connection
   * that reads without a token keeps reading until the page leaves. Rejects
   * with RuntimeError (configuration) under `signIn: 'none'`.
   *
   * `intent` says why. `'sign-in'` (the default) lets the Pod reuse a grant
   * this app already has and return at once. `'change-sharing'` asks the
   * Pod to show its consent page (`prompt=consent`) even then, so the person
   * can share more or fewer Contexts. Only that one request carries it:
   * restoring, renewing and later sign-ins do not.
   *
   * `access` asks for named access instead, never together with `intent`: the
   * person decides about exactly those Contexts and permissions, and every
   * grant the app already has stays. A saved session keeps its client ID for
   * it, as grants belong to that ID. The request is stored with the attempt
   * only, so the callback can report it (`StartupReport.requestedAccess`).
   * Access no Pod accepts (none, an unknown permission, another Pod's
   * Context) rejects with OAuthError (configuration, field `access`) before
   * any request. A Pod that takes no such requests rejects with OAuthError
   * (configuration, field `authorization_details_types_supported`) before the
   * page leaves, never as an ordinary sign-in, whose choice would replace all
   * grants. Resolves without leaving when another tab signed in to this Pod
   * for the first time meanwhile; nothing was asked for then.
   */
  beginAuthorization(id: string, options?: AuthorizationRequest): Promise<void>;
  /**
   * Stays on this page instead of the sign-in that `beginAuthorization`
   * started here: for a navigation the browser stopped, or one the person
   * kept the page from (a leave prompt's **Stay**), which leaves the
   * connection `leaving`. A navigation of this document still loading is
   * stopped first (`window.stop()`), unless `navigate` returned `'signal'`,
   * and the `signal` given to `navigate` aborts. A re-authorization restores
   * the session it is pending beside (`restoring`, then `active`, or `ended`
   * if it cannot), as when the page comes back from the back/forward cache,
   * and its attempt stays for its callback; a first sign-in ends
   * `interrupted` here, without a request, and its saved attempt is retired
   * like a failed first sign-in; the silent first sign-in is signed out,
   * its attempt kept for its answer.
   * Returns whether such an attempt was abandoned; `false` changes nothing.
   */
  cancelAuthorization(id: string): boolean;
  /**
   * Signs out on this device: blocks this connection locally, then removes its
   * saved session. The connection stays listed as
   * `signed-out { problem: 'disconnected' }` with its address and remembered
   * Context, also after a reload, until `forget(id)`; with
   * `rememberPods: false` it is forgotten instead. A failed durable write
   * returns `blocked-locally` and publishes an ended session with
   * `problem: 'disconnected', saved: false`. Retry explicitly. Neither outcome
   * revokes sharing or deletes Pod data. Under `signIn: 'optional'` the
   * connection then reads without a token, also with `rememberPods: false`;
   * its address is then not kept, and it reports `signed-out` without a
   * `problem`, as a Pod never signed in to. Rejects with
   * RuntimeError (configuration) under `signIn: 'none'`.
   */
  disconnect(id: string): Promise<DisconnectResult>;
  /**
   * Signs out like `disconnect` if needed, then deletes the connection's
   * record and its remembered Context choice, and removes it from the
   * snapshot. A failed durable deletion returns `blocked-locally` like
   * `disconnect`; retry explicitly. Neither revokes sharing nor deletes Pod
   * data. Under `signIn: 'optional'` a forgotten default Pod is listed again
   * as a new connection that reads without a token. Rejects with
   * RuntimeError (configuration) under `signIn: 'none'`.
   */
  forget(id: string): Promise<DisconnectResult>;
  loadContexts(
    id: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<BoundRead<CatalogueResult>>;
  /**
   * Reads registry labels for Contexts the app names explicitly, for example
   * the entries of its own list menu, and publishes them in `catalogue.labels`.
   * Without this call only the selected Context's label is read.
   *
   * At most 20 IRIs per call (more reject with RuntimeError (configuration)
   * before any request). Only Contexts the ready catalogue lists as readable
   * are read; others are ignored. Labels are display text, never identities or
   * grants, and never block selection or reads. Cached, coalesced and
   * invalidated like the selected label: a failure or absent label keeps the
   * IRI/name fallback without automatic retry, and changed rights, grants,
   * session end or a new authorization drop them. A selection change does not
   * abort them, also when the call joined the selected Context's read in
   * flight. Resolves once every read it started or joined settled or was
   * dropped; the labels arrive through the snapshot.
   */
  loadContextLabels(id: string, iris: readonly string[]): Promise<void>;
  /**
   * Tries again to restore a saved session whose restoration could not reach
   * its Pod (`session.restorable`), as coming back online does automatically.
   * The connection reports `restoring`, then `active` or `ended` again. Does
   * nothing for any other session; never starts a sign-in.
   */
  retryRestore(id: string): Promise<void>;
  selectContext(id: string, iri: string): void;
  bind(id: string): BoundView;
  /**
   * A view of one explicit Context of a signed-in eligible connection, or of
   * one that reads without a token (`reading: 'anonymous'`), for
   * example the Context a Pod-overview row names. It never changes or
   * remembers the selection and loads no label. It is always its own handle,
   * also when `contextIri` is the selected Context, and it survives selection
   * changes. Repeated calls return the same handle for the same authorization
   * lifetime (connection, generation, subject).
   *
   * Access follows the last confirmed catalogue evidence for this Context, as
   * for the selected view: without it, or once a successful catalogue removes
   * the permission, requests are not dispatched. A permission change for this
   * Context, changed grants, session end (also when a renewal answers for
   * another subject), a new authorization or disconnect invalidate its pending
   * reads; a selection change does not.
   *
   * It shares write observation with every other handle for the same Context of
   * this authorization lifetime, including the selected view: writes made
   * through the SDK's editors and hooks on either refresh the other's lists and
   * retire its success feedback.
   *
   * Throws `RuntimeError('disconnected')` without an eligible signed-in
   * session or anonymous reading, and `RuntimeError('configuration')` for an IRI that is not a
   * Context of this connection's Pod, or for another Context than an exact
   * preset `contextIri` on the preset's Pod.
   */
  bindContext(id: string, contextIri: string): BoundView;
  /** Requires a signed-in eligible connection, or one that reads without a token,
   * but neither selection nor catalogue; throws `RuntimeError('disconnected')`
   * while restoring, or after the session ended under `signIn: 'required'`.
   * Missing required scopes leave the handle current with read=false and stop dispatch.
   * Pod 403 returns refused without catalogue recovery or inferred session changes.
   */
  bindPod(id: string): BoundPod;
  /**
   * Ends this runtime at once. Its session lease is released once the
   * attempt to put back an address that a first sign-in still in flight
   * replaced has settled, also when that write failed. A replacement runtime
   * in the same page, with the same SDK module instance and the same `locks`
   * object (the default `navigator.locks` is one), waits for that in
   * `initialize()` instead of reporting `busy`.
   */
  dispose(): void;
}
