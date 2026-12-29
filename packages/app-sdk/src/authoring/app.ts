import { accessList } from '@sempods/client-sdk/oauth/host';
import type { ContextAccess } from '@sempods/client-sdk/oauth';
import type {
  AuthorizationRequest,
  BrowserRuntime,
  Connection,
  StartupReport,
  PodPreset,
} from '../runtime/types.js';
import { RuntimeError } from '../runtime/errors.js';
import { activeMemories } from '../runtime/context-memory.js';
import type { BoundPod, BoundView } from '../runtime/view.js';
import {
  createAccessTracker,
  type AccessPrompt,
  type AccessState,
} from './access.js';

export interface LeaveGuard {
  /**
   * Which guarded changes leave this guard, so ask about and discard it:
   * - `local` (also when omitted): every change: `navigate`, `selectContext`
   *   and the connection actions (`selectConnection`, `connect`, `authorize`,
   *   `disconnect`, `forget`).
   * - `target`: survives `navigate` (row navigation); left by the others.
   * - `connection`: survives `selectContext`, for a draft bound to an explicit
   *   Context rather than the selection; left by the others.
   * - `explicit`: survives `navigate` and `selectContext`, for a creation in an
   *   explicit Context that row navigation does not touch; left by connection
   *   actions.
   *
   * `disconnect` and `forget` of a connection other than the active one
   * leave only the guards of that connection (`connectionId`); a guard that
   * does not name its connection is left when it is `connection` or
   * `explicit`, which may be bound to that Pod.
   *
   * A pending write (`blocked()`) blocks every change, except that a
   * `connection` or `explicit` guard does not block `selectContext`, which
   * leaves it alone, a guard with `connection` does not block the connection
   * actions that leave it alone, and signing out of or forgetting another
   * connection is blocked only by the guards it leaves.
   */
  readonly scope?: 'local' | 'target' | 'connection' | 'explicit';
  /**
   * The connection this guard's work belongs to, when known. Signing out of
   * or forgetting a connection that is not the active one leaves the guards
   * that name it here (or in `connection`), keeps those that name another
   * one, and, of the guards that name none, leaves only `connection` and
   * `explicit` ones, which may be bound to it: the selected view stays.
   */
  readonly connectionId?: string;
  /**
   * The connection whose explicit Context this work belongs to, set when it
   * stays with that connection rather than with the active one (an
   * origin-bound overview row or editor, #408). Connection actions then
   * leave it only when they act on that connection (`disconnect` and
   * `forget` with its ID, and the access prompts doing the same) or leave
   * the page for a sign-in: `authorize` of any connection, `connect` under
   * `signIn: 'required'` and a prompt's sign-in. `selectConnection`,
   * `selectTarget` on another Pod, `connect` without a sign-in and
   * `disconnect`/`forget` of other connections neither ask about it nor
   * discard it, and its pending write does not block them. Without it (and
   * without `connectionId`), every connection action on the active
   * connection leaves the guard.
   */
  readonly connection?: string;
  unconfirmed?(): boolean;
  blocked(): boolean;
  dirty(): boolean;
  discard(): void;
  /**
   * Tells the controller that `dirty()` or `blocked()` may have changed, so
   * the browser's leave prompt follows them (see
   * `AppControllerOptions.unloadPrompt`). Without it, a guard is read again
   * only when the controller itself changes or another guard reports.
   */
  subscribe?(listener: () => void): () => void;
}
/** A readable Context of one connection: what `selectTarget` selects. */
export interface ContextTarget {
  readonly connectionId: string;
  readonly contextIri: string;
}
/**
 * What `selectTarget` did:
 * - `selected`: that connection is active with that Context, also when it
 *   already was.
 * - `declined`: the person stayed, or the prompt was cancelled.
 * - `blocked`: a pending write, another change preparing or asking, or a
 *   Pod's sign-in redirect (`leaving`), also one that started while the
 *   person was asked.
 * - `unavailable`: the target cannot be selected, before asking or because it
 *   disappeared while the person was asked: no such `connection`, its
 *   `session` neither reads (`Connection.reading`) nor holds the required
 *   access, its `catalogue` is
 *   not loaded, the Context is `unlisted` as readable, or the `preset` names
 *   another Context of that Pod.
 */
export type TargetSelection =
  | { readonly kind: 'selected' }
  | { readonly kind: 'declined' }
  | { readonly kind: 'blocked' }
  | {
      readonly kind: 'unavailable';
      readonly reason:
        'connection' | 'session' | 'catalogue' | 'unlisted' | 'preset';
    };
type Unavailable = Extract<TargetSelection, { kind: 'unavailable' }>['reason'];
/**
 * Internal: whether a prompt's target is there: `gone` withdraws the prompt,
 * `later` (a catalogue being read) keeps it, but confirming runs nothing.
 */
export type Availability = 'yes' | 'later' | 'gone';

/** Why a target cannot be selected now, from the runtime's own facts. */
export function targetProblem(
  connections: readonly Connection[],
  preset: PodPreset | undefined,
  target: ContextTarget,
): Unavailable | null {
  const connection = connections.find((c) => c.id === target.connectionId);
  if (!connection) return 'connection';
  // Signed in, or reading without a token (`signIn: 'optional'` or `'none'`).
  if (
    connection.reading === null ||
    connection.missingRequiredScopes.length > 0
  )
    return 'session';
  if (
    connection.podUrl === preset?.podUrl &&
    preset.contextIri !== undefined &&
    target.contextIri !== preset.contextIri
  )
    return 'preset';
  if (connection.catalogue.kind !== 'ready') return 'catalogue';
  if (
    !connection.catalogue.contexts.some(
      (c) => c.iri === target.contextIri && c.readable,
    )
  )
    return 'unlisted';
  return null;
}

/** Whether controller startup has settled: `startup` or `startupError` is set. */
export function startupSettled(
  snapshot: Pick<AppSnapshot, 'startup' | 'startupError'>,
) {
  return snapshot.startup !== undefined || snapshot.startupError !== undefined;
}
/**
 * How long the startup choice waits for the remembered connection while
 * another already works (#305). A reasoned starting value, not a measured
 * limit: a healthy discovery answers well within a second.
 */
const STARTUP_GRACE = 5_000;
/** Signed in with every required scope: the app can work with it. */
function works(c: Connection) {
  return c.reading === 'session' && c.missingRequiredScopes.length === 0;
}
/**
 * A connection the app cannot work with although it had a session: ended
 * (not by a chosen sign-out; also unreachable) or missing required scopes.
 */
function cannotWork(c: Connection) {
  const s = c.session;
  if (s.kind === 'ended') return s.problem !== 'disconnected';
  return (
    (s.kind === 'active' || s.kind === 'renewing') &&
    c.missingRequiredScopes.length > 0
  );
}
/**
 * A guarded change: row navigation, a Context selection, or a connection
 * action with the connections it acts on (`on`; none for a change of the
 * active connection alone, `all` for one that may leave the page to sign in).
 * `beside` marks signing out of or forgetting a connection that is not the
 * active one: the selected view stays.
 */
type Change =
  | 'navigate'
  | 'context'
  | { readonly on: readonly string[] | 'all'; readonly beside?: true };
/** A change of the active connection that acts on no connection's session. */
const switching: Change = { on: [] };
/**
 * Whether a guarded change leaves a guard (see `LeaveGuard.scope`,
 * `LeaveGuard.connectionId` and `LeaveGuard.connection`).
 */
function leaves(change: Change, guard: LeaveGuard) {
  if (change === 'navigate')
    return guard.scope !== 'target' && guard.scope !== 'explicit';
  if (change === 'context')
    return guard.scope !== 'connection' && guard.scope !== 'explicit';
  if (change.on === 'all') return true;
  if (guard.connection !== undefined)
    return change.on.includes(guard.connection);
  if (!change.beside) return true;
  // Only that connection's work goes; the selected view stays, and an
  // explicit Context whose connection is unknown may be bound to it.
  return guard.connectionId !== undefined
    ? change.on.includes(guard.connectionId)
    : guard.scope === 'connection' || guard.scope === 'explicit';
}
export interface AppSnapshot {
  /** Compatibility default is required; on-demand leaves discovery to scoped flows. */
  readonly contextSelection: 'required' | 'on-demand';
  /** The runtime's `signIn` mode: whether the app offers signing in at all. */
  readonly signIn: BrowserRuntime['signIn'];
  readonly preset: PodPreset | undefined;
  /** Immutable runtime policy; undefined means unrestricted. */
  readonly allowedPods?: readonly string[];
  readonly startup: StartupReport | undefined;
  readonly startupError: unknown;
  /**
   * The app is still starting: show a startup screen (`AppStartup`), never a
   * sign-in screen, a Context chooser or a loading card. True from `start()`
   * until the first usable screen, then false for the controller's lifetime;
   * a later restoration, Pod switch or Context demand keeps its own states.
   * While true, at least one holds:
   * - startup has not settled (`startup` and `startupError` unset);
   * - the active connection is `restoring` or `leaving`, or the startup
   *   choice waits for another Pod (see `activeId`);
   * - the active connection reads with its required scopes and needs a
   *   Context whose first catalogue has not settled: always under
   *   `contextSelection: 'required'`; under `'on-demand'` while a flow
   *   demands a selected Context (`TargetScreen`), not for discovery alone.
   * It ends as soon as a gate, the active connection's prompt, a Context
   * chooser, a catalogue failure or content has to show instead.
   */
  readonly starting: boolean;
  /**
   * Whether the startup's failed or cancelled callback still needs presenting.
   * Cleared once the person selects another connection, disconnects or
   * forgets one, starts a sign-in or dismisses the callback's prompt;
   * `startup` itself stays unchanged.
   * @deprecated Read `access` instead; kept until 1.0.
   */
  readonly callbackNotice: boolean;
  /**
   * Access and session outcomes that need attention, derived from the facts
   * above: a blocking one for a sign-in screen, and action and info prompts
   * for the app's own dialogs, banners and toasts. See `AccessState`.
   */
  readonly access: AccessState;
  readonly connections: readonly Connection[];
  /**
   * The connection the app works with. Without an earlier choice it is among
   * the preset's Pod's connections (with a preset), else among all: the one
   * the app last worked with while it has a session, else the first that is
   * not merely remembered (`signed-out`), else the first remembered one.
   *
   * While that startup choice is open, it gives way to another connection
   * that works (signed in with every required scope): when it cannot work
   * itself (its session ended, it is unreachable, or a required scope is
   * missing), or when it still restores after a grace period of 5 seconds.
   * Ended or unreachable while another still restores, the choice waits for
   * that one (`access.pending`). It never switches back. The choice closes
   * once the active connection works, the person starts a guarded action, or
   * the active connection's outcome shows; a returning sign-in's connection,
   * and one the person chose, never give way. No switch happens while a
   * guard holds work. See the multi-Pod startup table in `browser-runtime.md`.
   */
  readonly activeId: string | null;
  /**
   * The selected Context's view of the active connection. `null` until startup
   * settles (`startup` or `startupError` set): while a returning sign-in
   * completes, saved sessions may already restore, and a draft started in that
   * window would be lost when the returning connection becomes active.
   * When a session ends and the connection reads without a token
   * (`signIn: 'optional'`), the earlier view, without access, stays while a
   * registered guard still holds work (a draft, a pending or unconfirmed
   * write); the view that reads without a token follows once that work is
   * resolved or discarded.
   */
  readonly view: BoundView | null;
  /** Reader for the active signed-in Pod; independent of selected Context and catalogue. */
  readonly pod: BoundPod | null;
  /**
   * A leave prompt is pending. It ends with `confirmLeave()` or `cancelLeave()`,
   * or by itself when the connection that was active when it asked stops being
   * active outside a guarded action (a returning sign-in, or that connection
   * removed): the controller then cancels it. Close a custom prompt whenever
   * this turns false.
   */
  readonly confirmingLeave: boolean;
  readonly unconfirmedLeave: boolean;
  /** Hosts must prevent new user input while a guarded action is preparing. */
  readonly changing: boolean;
}
export interface AppControllerOptions {
  /** Required preserves automatic catalogues; on-demand uses explicit discovery/Context flows. */
  readonly contextSelection?: 'required' | 'on-demand';
  /**
   * While started and a registered guard is dirty or blocked (a draft, a
   * pending or unconfirmed write), the controller adds one `beforeunload`
   * listener to `window`, so reloading, closing the tab, typing an address
   * or going back past the app asks with the browser's own prompt. It
   * removes the listener once nothing is left, so a clean page keeps its
   * back/forward cache. `false` never adds it, for an app that keeps its
   * drafts across reloads itself. Default `true`.
   */
  readonly unloadPrompt?: boolean;
}

type Navigation = (
  action: () => void | Promise<void>,
  retained: ReadonlySet<LeaveGuard>,
) => Promise<boolean>;
const retainedNavigation = new WeakMap<object, Navigation>();
/**
 * Internal: reopening retained work does not leave its guards. Other guards,
 * pending writes and an existing transition still apply. No public bypass API.
 */
export function navigateRetaining(
  app: AppController,
  action: () => void | Promise<void>,
  retained: ReadonlySet<LeaveGuard>,
): Promise<boolean> {
  return (
    retainedNavigation.get(app)?.(action, retained) ?? app.navigate(action)
  );
}
const checkedNavigation = new WeakMap<
  object,
  (
    action: () => void | Promise<void>,
    available: () => Availability,
    followsActive: boolean,
  ) => Promise<boolean>
>();
/**
 * Internal: row navigation to a destination that can go away while the
 * person is asked, such as a row whose Context loses access or a row of
 * another connection (#408). Losing it withdraws the prompt, as for
 * `selectTarget`: nothing runs and no guard is discarded; while it is
 * `later`, confirming runs nothing either. With `followsActive` false
 * another active connection keeps the prompt: the destination does not
 * depend on it. No public API.
 */
export function navigateWhile(
  app: AppController,
  action: () => void | Promise<void>,
  available: () => Availability,
  followsActive: boolean,
): Promise<boolean> {
  const navigate = checkedNavigation.get(app);
  if (navigate) return navigate(action, available, followsActive);
  return available() !== 'gone' ? app.navigate(action) : Promise.resolve(false);
}
/**
 * Selection/leave policy, the active Pod reader and the Context-discovery policy
 * (`contextSelection`). Authentication and request authority remain in the runtime.
 */
export function createAppController(
  runtime: BrowserRuntime,
  options: AppControllerOptions = {},
) {
  const contextSelection = options.contextSelection ?? 'required';
  const defaultPodUrl =
    runtime.preset?.podUrl ??
    (runtime.allowedPods?.length === 1 ? runtime.allowedPods[0] : undefined);
  const listeners = new Set<() => void>();
  const guards = new Set<LeaveGuard>();
  const unloadPrompt = options.unloadPrompt ?? true;
  let unsubscribe: (() => void) | undefined;
  /** The guards a confirmed change leaves while its action runs. */
  let discarding: ReadonlySet<LeaveGuard> | undefined;
  let prompting = false;
  // The browser's own prompt, whose text cannot be chosen. One function per
  // controller, so another controller's removal leaves this one in place.
  const askBeforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Older browsers prompt only for a set `returnValue`.
    event.returnValue = '';
  };
  let changing = false;
  let startVersion = 0;
  let startup: StartupReport | undefined;
  let startupError: unknown;
  let callbackNotice = false;
  let activeId: string | null = null;
  /** The runtime's memory of the connection the app last worked with. */
  const memory = activeMemories.get(runtime);
  /** The connection last written to `memory` by this controller. */
  let remembered: string | undefined;
  /**
   * How the active connection was chosen: by the startup rule, as a
   * fallback for one that could not work (not remembered), or by the person
   * (or a returning sign-in), which never gives way.
   */
  let chosenBy: 'start' | 'fallback' | 'person' = 'start';
  /** The startup choice may still give way to another connection (#305). */
  let choosing = true;
  /** The app has not reached its first usable screen (`AppSnapshot.starting`). */
  let starting = true;
  /** A flow demands a selected Context (`TargetScreen`), told by the provider. */
  let selectionDemand = false;
  let graceExpired = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The active connection at the last publish (snapshots are immutable), to notice a sign-out. */
  let previous: Connection | undefined;
  const tracker = createAccessTracker();
  let view: BoundView | null = null;
  /** `view` is kept for unresolved work while the runtime has a newer one. */
  let held = false;
  let pod: BoundPod | null = null;
  let pending:
    | {
        action: () => void | Promise<void>;
        change: Change;
        resolve: (accepted: boolean) => void;
        /**
         * The connection that was active when the person was asked; `null`
         * for a prompt that is not about the active one.
         */
        activeId: string | null;
        retained?: ReadonlySet<LeaveGuard>;
        /**
         * Whether the action's target can be selected: `gone` withdraws the
         * prompt; `later` (a catalogue being read) keeps it, but confirming
         * then runs nothing.
         */
        available?: () => Availability;
      }
    | undefined;
  let snapshot: AppSnapshot = {
    contextSelection,
    signIn: runtime.signIn,
    preset: runtime.preset,
    ...(runtime.allowedPods ? { allowedPods: runtime.allowedPods } : {}),
    startup,
    startupError,
    starting,
    callbackNotice,
    access: tracker.derive({
      signIn: runtime.signIn,
      startup,
      startupError,
      callbackNotice,
      connections: runtime.getSnapshot(),
      activeId,
    }),
    connections: runtime.getSnapshot(),
    activeId,
    view,
    pod,
    confirmingLeave: false,
    unconfirmedLeave: false,
    changing,
  };
  /** The connections to work with without a choice: the preset's Pod's, else all. */
  function candidates(connections: readonly Connection[], except?: string) {
    return connections.filter(
      (c) =>
        c.id !== except &&
        (!runtime.preset || c.podUrl === runtime.preset.podUrl),
    );
  }
  /** One with a session (signed in, restoring or ended), not merely remembered. */
  const inSession = (c: Connection) => c.session.kind !== 'signed-out';
  /** Whether nothing a change would leave holds work: no automatic switch otherwise. */
  function quiet() {
    return (
      !blocked(switching) &&
      !leavingGuards(switching).some((g) => g.dirty() || g.unconfirmed?.())
    );
  }
  /**
   * The startup choice (#305): whether the active connection gives way to
   * another that works, and whether the choice still waits. Returns the
   * connection to work with and whether nothing should be derived yet.
   */
  function choose(
    connection: Connection | undefined,
    connections: readonly Connection[],
  ): { connection: Connection | undefined; waiting: boolean } {
    if (!choosing || chosenBy === 'person' || !connection)
      return { connection, waiting: false };
    if (works(connection)) {
      choosing = false;
      return { connection, waiting: false };
    }
    const failed = cannotWork(connection);
    const restoring = connection.session.kind === 'restoring';
    if (!failed && !restoring) {
      // Settled without a session to fall back from (reading without a
      // token, a remembered Pod): nothing to choose.
      choosing = false;
      return { connection, waiting: false };
    }
    if (!failed && !graceExpired) return { connection, waiting: false };
    if (!quiet()) {
      choosing = false;
      return { connection, waiting: false };
    }
    const others = candidates(connections, connection.id);
    const replacement = others.find(works);
    if (replacement) {
      chosenBy = 'fallback';
      choosing = false;
      view = null;
      return { connection: replacement, waiting: false };
    }
    if (!failed) return { connection, waiting: false };
    if (others.some((c) => c.session.kind === 'restoring'))
      return { connection, waiting: true };
    // Nothing can take over: its gate or prompt shows, as before.
    choosing = false;
    return { connection, waiting: false };
  }
  /** Whether the app still starts (`AppSnapshot.starting`), before the latch. */
  function stillStarting(
    connection: Connection | undefined,
    settled: boolean,
    waiting: boolean,
  ) {
    if (!settled || waiting) return true;
    if (!connection) return false;
    const kind = connection.session.kind;
    if (kind === 'restoring' || kind === 'leaving') return true;
    // A Context is needed and its first catalogue is still being read.
    const catalogue = connection.catalogue;
    return (
      connection.reading !== null &&
      connection.missingRequiredScopes.length === 0 &&
      (contextSelection === 'required' || selectionDemand) &&
      (catalogue.kind === 'unknown' ||
        (catalogue.kind === 'loading' && !catalogue.contexts))
    );
  }
  function publish() {
    const connections = runtime.getSnapshot();
    let connection = connections.find((c) => c.id === activeId);
    // The active connection was just signed out (a remembered Pod stays
    // listed): like a removed one, it gives way to one with a session.
    const signedOut =
      previous !== undefined &&
      previous.id === connection?.id &&
      inSession(previous) &&
      !inSession(connection);
    if (signedOut) {
      const next = candidates(connections, activeId!).find(inSession);
      if (next) {
        connection = next;
        chosenBy = 'start';
        view = null;
      }
    }
    if (!connection) {
      const options = candidates(connections);
      const preferred = memory?.recall();
      connection =
        options.find((c) => c.id === preferred && inSession(c)) ??
        options.find(inSession) ??
        options[0];
      if (connection) chosenBy = 'start';
    }
    const chosen = choose(connection, connections);
    connection = chosen.connection;
    if (!choosing) stopGrace();
    // The connection the app works with is preferred on the next start,
    // unless it only stood in for one that could not work.
    if (
      connection &&
      connection.id !== remembered &&
      works(connection) &&
      chosenBy !== 'fallback'
    ) {
      remembered = connection.id;
      memory?.remember(connection.id);
    }
    activeId = connection?.id ?? null;
    previous = connection;
    // Before the prompt check below: a leave prompt for a prompt's action is
    // withdrawn once that prompt is no longer current.
    const access = tracker.derive({
      signIn: runtime.signIn,
      startup,
      startupError,
      callbackNotice,
      connections,
      activeId,
      choosing: chosen.waiting,
    });
    // A prompt is about the connection it was asked for. That connection
    // stopping being active without a guarded action (a returning sign-in, a
    // removed or signed-out connection) cancels it: nothing runs and no guard
    // is discarded. A prompt asked without any active connection is not about
    // one. A redirect that started meanwhile (`navigating`) cancels it too.
    if (
      pending &&
      ((pending.activeId !== null &&
        (pending.activeId !== activeId || signedOut)) ||
        pending.available?.() === 'gone' ||
        connections.some((c) => c.session.kind === 'leaving'))
    ) {
      pending.resolve(false);
      pending = undefined;
    }
    pod = null;
    if (connection && connection.reading !== null)
      pod = runtime.bindPod(connection.id);
    // No Context-bound screen before startup settles, so no draft can start on
    // a connection that a returning sign-in is about to replace (#80).
    const settled = startupSettled({ startup, startupError });
    held = false;
    if (!settled || !connection || !connection.selectedContext) view = null;
    else {
      try {
        const next = runtime.bind(connection.id);
        // A session that ended by itself makes the connection read without a
        // token (`signIn: 'optional'`): a new view of the same target. Work
        // left on the old one (a draft, a pending or unconfirmed write) is
        // same-target access loss, under the stores' rule (`keepsWork`): the
        // old view, now without access, stays until that work is resolved or
        // discarded. Its write authority does not come back, and a new
        // session (another authorization) never keeps it.
        held =
          view !== null &&
          next !== view &&
          connection.reading !== 'session' &&
          view.podUrl === next.podUrl &&
          view.contextIri === next.contextIri &&
          !view.getSnapshot().current &&
          unresolved();
        if (!held) view = next;
      } catch {
        // Same-target recovery must keep its editor mounted; the old view is now ineligible.
        if (
          view?.contextIri !== connection.selectedContext ||
          view?.podUrl !== connection.podUrl
        )
          view = null;
      }
    }
    if (starting) starting = stillStarting(connection, settled, chosen.waiting);
    snapshot = Object.freeze({
      contextSelection,
      signIn: runtime.signIn,
      preset: runtime.preset,
      ...(runtime.allowedPods ? { allowedPods: runtime.allowedPods } : {}),
      startup,
      startupError,
      starting,
      callbackNotice,
      access,
      connections,
      activeId,
      view,
      pod,
      confirmingLeave: Boolean(pending),
      unconfirmedLeave: Boolean(
        pending &&
        leavingGuards(pending.change, pending.retained).some((g) =>
          g.unconfirmed?.(),
        ),
      ),
      changing,
    });
    followUnload();
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
    // Load each accepted connection independently; failed checks await an explicit retry.
    for (const connection of contextSelection === 'required'
      ? connections
      : []) {
      if (
        (connection.session.kind === 'active' ||
          connection.reading === 'anonymous') &&
        connection.catalogue.kind === 'unknown'
      )
        void runtime.loadContexts(connection.id).catch(() => {});
    }
  }
  /**
   * One `beforeunload` listener while started and a guard holds unsaved work,
   * none otherwise: a registered one can keep the page out of the back/forward
   * cache. A confirmed change's own navigation (a sign-in) does not ask again
   * about the guards it is discarding.
   */
  function followUnload() {
    const ask =
      unloadPrompt &&
      unsubscribe !== undefined &&
      typeof window !== 'undefined' &&
      [...guards].some(
        (g) => !discarding?.has(g) && (g.dirty() || g.blocked()),
      );
    if (ask === prompting) return;
    prompting = ask;
    if (ask) window.addEventListener('beforeunload', askBeforeUnload);
    else window.removeEventListener('beforeunload', askBeforeUnload);
  }
  /**
   * Whether a guard of the selected view holds work: a draft, a pending or an
   * unconfirmed write. Guards of explicit Contexts (`connection`, `explicit`)
   * keep their own bindings and do not hold the selected one.
   */
  function unresolved() {
    for (const g of guards)
      if (
        g.scope !== 'connection' &&
        g.scope !== 'explicit' &&
        (g.dirty() || g.blocked() || g.unconfirmed?.())
      )
        return true;
    return false;
  }
  /** A guard changed: follow the leave prompt, and release a held view. */
  function guardChanged() {
    // Every edit of a draft reports here: publish only once the work is gone.
    if (held && !unresolved()) publish();
    else followUnload();
  }
  /** The guards a change leaves: asked about first, discarded once it ran. */
  function leavingGuards(change: Change, retained?: ReadonlySet<LeaveGuard>) {
    return [...guards].filter((g) => !retained?.has(g) && leaves(change, g));
  }
  /**
   * Whether a pending write blocks a change: row navigation always, a
   * Context selection or connection action unless it leaves the guard alone.
   */
  function blocked(change: Change) {
    return [...guards].some(
      (g) => (change === 'navigate' || leaves(change, g)) && g.blocked(),
    );
  }
  /**
   * The page is on its way to a Pod's sign-in, the selected one's or
   * another's: no connection action may start, or replace, another redirect.
   */
  function navigating() {
    return runtime
      .getSnapshot()
      .some((connection) => connection.session.kind === 'leaving');
  }
  /** A connection action on one connection that stays on the page. */
  const on = (id: string): Change => ({ on: [id] });
  /**
   * A sign-in leaves the page (`beginAuthorization`), and with it the work
   * of every connection.
   */
  const signingIn: Change = { on: 'all' };
  /**
   * `connect` signs in under `signIn: 'required'` or for named access;
   * otherwise it only switches.
   */
  const connectChange = (access?: readonly ContextAccess[]): Change =>
    runtime.signIn === 'required' || access ? signingIn : switching;
  /**
   * Named access as a Pod takes it. Checked before the person is asked about
   * drafts or a Pod is added: a request that cannot be sent discards nothing.
   */
  function askable(
    access: readonly ContextAccess[],
    podUrl: string | undefined,
  ) {
    if (runtime.signIn === 'none' || podUrl === undefined)
      throw new RuntimeError('configuration');
    return accessList(access, podUrl);
  }
  async function guard(
    action: () => void | Promise<void>,
    change: Change,
    retained?: ReadonlySet<LeaveGuard>,
    available?: () => Availability,
    /**
     * Whether the action is about the active connection, so that its prompt
     * ends once another one becomes active; `false` for a destination of its
     * own, which `available` follows instead.
     */
    followsActive = true,
  ): Promise<boolean> {
    if (changing || pending || navigating() || blocked(change)) return false;
    // The person acts: the startup choice no longer changes the connection.
    choosing = false;
    stopGrace();
    if (!leavingGuards(change, retained).some((g) => g.dirty())) {
      changing = true;
      publish();
      try {
        await action();
        return true;
      } finally {
        changing = false;
        publish();
      }
    }
    return new Promise<boolean>((resolve) => {
      pending = {
        action,
        resolve,
        change,
        activeId: followsActive ? activeId : null,
        ...(retained ? { retained } : {}),
        ...(available ? { available } : {}),
      };
      publish();
    });
  }
  function stopGrace() {
    if (graceTimer === undefined) return;
    clearTimeout(graceTimer);
    graceTimer = undefined;
  }
  const controller = {
    runtime,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      const version = ++startVersion;
      if (choosing && !graceExpired && graceTimer === undefined)
        graceTimer = setTimeout(() => {
          graceTimer = undefined;
          graceExpired = true;
          if (version === startVersion && choosing) publish();
        }, STARTUP_GRACE);
      unsubscribe ??= runtime.subscribe(publish);
      publish();
      void runtime.initialize().then(
        (report) => {
          if (version !== startVersion) return;
          if (!startup) {
            // The returning sign-in's connection becomes active, also when it
            // failed, so its cause and recovery are shown next to it. A later
            // controller over the same runtime gets the same report: a
            // connection retired since then (signed out with a reason) is
            // not reactivated.
            const returned = runtime
              .getSnapshot()
              .find(
                (c) =>
                  c.id === (report.connectionId ?? report.attemptConnectionId),
              );
            if (
              returned &&
              !(
                returned.session.kind === 'signed-out' &&
                returned.session.problem !== undefined
              )
            ) {
              activeId = returned.id;
              chosenBy = 'person';
            }
            callbackNotice =
              report.interaction === 'failed' ||
              report.interaction === 'cancelled';
          }
          startup = report;
          publish();
        },
        (error) => {
          if (version !== startVersion) return;
          startupError = error;
          publish();
        },
      );
    },
    /** Provider cleanup does not dispose a caller-owned runtime (including StrictMode probes). */
    stop() {
      startVersion++;
      stopGrace();
      unsubscribe?.();
      unsubscribe = undefined;
      pending?.resolve(false);
      pending = undefined;
      followUnload();
    },
    register(guard: LeaveGuard) {
      guards.add(guard);
      // Its own callback: guards sharing one subscription source (the lanes
      // of a group) must not unsubscribe each other.
      const stop = guard.subscribe?.(() => guardChanged());
      followUnload();
      return () => {
        guards.delete(guard);
        stop?.();
        guardChanged();
      };
    },
    /**
     * Local navigation only; remote mutations must use the edit helpers.
     * Guarded like the actions below.
     */
    navigate: (action: () => void | Promise<void>) => guard(action, 'navigate'),
    /** Runs the pending prompt's action, then discards the guards it leaves. */
    async confirmLeave() {
      const intent = pending;
      if (!intent || blocked(intent.change)) return;
      pending = undefined;
      // A target gone meanwhile: nothing runs and no guard is discarded.
      if (intent.available && intent.available() !== 'yes') {
        intent.resolve(false);
        publish();
        return;
      }
      const leaving = leavingGuards(intent.change, intent.retained);
      discarding = new Set(leaving);
      changing = true;
      publish();
      try {
        await intent.action();
        // The navigation happened: every guard is discarded, and one throwing
        // host discard neither stops the others nor reports a failed leave.
        for (const g of leaving) {
          try {
            g.discard();
          } catch (error) {
            queueMicrotask(() => {
              throw error;
            });
          }
        }
        intent.resolve(true);
      } catch (error) {
        intent.resolve(false);
        throw error;
      } finally {
        discarding = undefined;
        changing = false;
        publish();
      }
    },
    /** Declines the pending prompt; its action resolves `false`. */
    cancelLeave() {
      pending?.resolve(false);
      pending = undefined;
      publish();
    },
    /**
     * Guarded actions: each asks first while a guard is dirty and resolves
     * `false`, discarding nothing, when a guard is blocked, the person declines,
     * or the prompt is cancelled (see `AppSnapshot.confirmingLeave`). While
     * any connection is `leaving`, the page is on its way to that Pod's
     * sign-in: each resolves `false` at once, so none replaces the redirect,
     * and a redirect that starts while the person is asked cancels the
     * prompt. Selecting the connection that is already active, or its
     * already selected Context, changes nothing and resolves `true`, also
     * then.
     */
    selectConnection(id: string) {
      if (id === activeId) return Promise.resolve(true);
      return guard(() => {
        if (!runtime.getSnapshot().some((c) => c.id === id))
          throw new RuntimeError('disconnected');
        activeId = id;
        chosenBy = 'person';
        view = null;
        callbackNotice = false;
        publish();
      }, switching);
    },
    /** Guarded like `selectConnection`. */
    selectContext(iri: string) {
      const id = activeId;
      if (!id) return Promise.resolve(false);
      if (
        snapshot.connections.find((c) => c.id === id)?.selectedContext === iri
      )
        return Promise.resolve(true);
      return guard(() => {
        runtime.selectContext(id, iri);
      }, 'context');
    },
    /**
     * One guarded switch to a readable Context of any signed-in connection,
     * with at most one leave prompt. A change of Pod leaves guards as
     * `selectConnection` does, the same Pod as `selectContext`. The Context
     * is selected on the target connection before it becomes active, so no
     * snapshot shows that Pod with its previous Context. A target that
     * disappears while the person is asked (its connection, its sign-in or
     * its listing) withdraws the prompt; a catalogue reload does not, but
     * confirming before it is read again selects nothing (`unavailable`).
     */
    async selectTarget(target: ContextTarget): Promise<TargetSelection> {
      const problem = () =>
        targetProblem(runtime.getSnapshot(), runtime.preset, target);
      const before = problem();
      if (before) return { kind: 'unavailable', reason: before };
      const { connectionId: id, contextIri: iri } = target;
      const same = id === activeId;
      if (
        same &&
        runtime.getSnapshot().find((c) => c.id === id)?.selectedContext === iri
      )
        return { kind: 'selected' };
      const change: Change = same ? 'context' : switching;
      if (changing || pending || blocked(change)) return { kind: 'blocked' };
      let accepted: boolean;
      try {
        accepted = await guard(
          () => {
            const gone = problem();
            if (gone) throw new RuntimeError('configuration');
            runtime.selectContext(id, iri);
            if (id !== activeId) {
              activeId = id;
              chosenBy = 'person';
              view = null;
              callbackNotice = false;
              publish();
            }
          },
          change,
          undefined,
          () => {
            const now = problem();
            return now === null
              ? 'yes'
              : now === 'catalogue'
                ? 'later'
                : 'gone';
          },
        );
      } catch (error) {
        // The target went away between the check and the switch.
        const gone = problem();
        if (error instanceof RuntimeError && gone)
          return { kind: 'unavailable', reason: gone };
        throw error;
      }
      if (accepted) return { kind: 'selected' };
      const after = problem();
      return after
        ? { kind: 'unavailable', reason: after }
        : navigating()
          ? { kind: 'blocked' }
          : { kind: 'declined' };
    },
    /**
     * Adds a Pod (or reuses its matching connection) and makes it
     * active. Under `signIn: 'required'` it then starts signing in; under
     * `'optional'` and `'none'` the connection reads without a token, and
     * `authorize(id)` signs in. Guarded like `selectConnection`. A failed
     * retirement (`ended.saved === false`) rejects with `RuntimeError('storage')`;
     * retry `disconnect`/`forget` before connecting again.
     *
     * With `access` it signs in under `'optional'` too and asks for exactly
     * that named access, as `authorize(id, { access })` does: a first sign-in
     * for an app that knows what it needs. It leaves the page, so it asks
     * about the drafts of every connection first.
     */
    async connect(
      url = defaultPodUrl,
      options?: { readonly access?: readonly ContextAccess[] },
    ) {
      const access =
        options?.access === undefined
          ? undefined
          : askable(options.access, url);
      return guard(connecting(url, access), connectChange(access));
    },
    /**
     * Signs in to an existing connection, or, with
     * `{ intent: 'change-sharing' }`, asks its Pod to show the consent page so
     * the person can change what this app may access. `{ access }` asks the
     * Pod for named access instead, beside the grants the app has (see
     * `BrowserRuntime.beginAuthorization`). Guarded like `selectConnection`;
     * failed retirement rejects with `RuntimeError('storage')` until retried.
     */
    async authorize(id: string, options?: AuthorizationRequest) {
      const podUrl = runtime
        .getSnapshot()
        .find((connection) => connection.id === id)?.podUrl;
      // An unknown connection is the runtime's to refuse.
      const request =
        options?.access !== undefined && podUrl !== undefined
          ? { ...options, access: askable(options.access, podUrl) }
          : options;
      return guard(authorizing(id, request), signingIn);
    },
    /**
     * Guarded like `selectConnection`. `true` means the action ran, not that
     * sign-out was saved. On failure the connection's ended session retains
     * `saved: false`; offer a retry. A signed-out active connection gives way
     * to another one with a session, as a removed one does. Signing out of
     * another connection keeps the selected view's drafts
     * (`LeaveGuard.scope`).
     */
    disconnect(id: string) {
      return retire(id, false);
    },
    /** Signs out if needed and forgets the Pod; guarded and reported like `disconnect`. */
    forget(id: string) {
      return retire(id, true);
    },
    /**
     * Retires a prompt of `access.prompts` that offers `dismiss`, for this
     * controller's lifetime; nothing is persisted. Dismissing a sign-in
     * callback's prompt also clears `callbackNotice`. Returns `false` and does
     * nothing for any other prompt.
     */
    dismiss(promptId: string) {
      const prompt = tracker.dismiss(promptId);
      if (!prompt) return false;
      if (callbackReasons.has(prompt.reason)) callbackNotice = false;
      publish();
      return true;
    },
  };
  function connecting(
    url: string | undefined,
    access?: readonly ContextAccess[],
  ) {
    return async () => {
      callbackNotice = false;
      const connection =
        runtime
          .getSnapshot()
          .find(
            (c) => c.id === activeId && c.podUrl === (url ?? defaultPodUrl),
          ) ?? (await runtime.connect(url));
      checkRetirement(connection);
      if (connection.session.kind === 'restoring')
        throw new RuntimeError('configuration');
      if (access) await runtime.beginAuthorization(connection.id, { access });
      else if (runtime.signIn === 'required')
        await runtime.beginAuthorization(connection.id);
      activeId = connection.id;
      chosenBy = 'person';
      publish();
    };
  }
  function checkRetirement(connection: Connection | undefined) {
    if (
      connection?.session.kind === 'ended' &&
      connection.session.saved === false
    )
      throw new RuntimeError('storage');
  }
  function authorizing(id: string, request?: AuthorizationRequest) {
    return async () => {
      callbackNotice = false;
      checkRetirement(
        runtime.getSnapshot().find((connection) => connection.id === id),
      );
      return request === undefined
        ? runtime.beginAuthorization(id)
        : runtime.beginAuthorization(id, request);
    };
  }
  /**
   * Signs out of, or forgets, a connection, guarded. Retiring another
   * connection than the active one keeps the selected view
   * (`LeaveGuard.scope`).
   */
  function retire(id: string, forget: boolean, available?: () => Availability) {
    const change: Change =
      activeId !== null && id !== activeId
        ? { on: [id], beside: true }
        : on(id);
    return guard(
      async () => {
        const outcome = await (forget
          ? runtime.forget(id)
          : runtime.disconnect(id));
        if (outcome.kind === 'disconnected') callbackNotice = false;
      },
      change,
      undefined,
      available,
    );
  }
  /**
   * Runs one offered prompt action. The prompt must still be current with
   * that action, before it runs and, through the guard's availability check,
   * again after a leave confirmation: a stale one runs and discards nothing.
   */
  async function runAccess(
    prompt: AccessPrompt,
    action: AccessPrompt['actions'][number],
  ): Promise<boolean> {
    const available = (): Availability =>
      tracker.current(prompt, action) ? 'yes' : 'gone';
    if (available() !== 'yes') return false;
    const id = prompt.connectionId;
    // What the prompt's action acts on: its connection, or every one for a
    // sign-in, which leaves the page.
    const guarded = (
      run: () => void | Promise<void>,
      change: Change = id ? on(id) : switching,
    ) => guard(run, change, undefined, available);
    switch (action) {
      case 'dismiss':
        return controller.dismiss(prompt.id);
      case 'reload':
        if (typeof location === 'undefined') return false;
        location.reload();
        return true;
      case 'retry':
        if (!id) return false;
        // Retrying a sign-out or removal that could not be saved.
        if (prompt.reason !== 'unreachable')
          return retire(id, false, available);
        await runtime.retryRestore(id);
        return true;
      case 'forget':
        return id ? retire(id, true, available) : false;
      case 'sign-in':
        // Missing scopes are granted on the consent page, which a reused
        // grant would skip.
        if (id)
          return guarded(
            authorizing(
              id,
              prompt.reason === 'missing-scopes'
                ? { intent: 'change-sharing' }
                : undefined,
            ),
            signingIn,
          );
        // Without a fixed address the app asks for one (`connect(url)`).
        return defaultPodUrl === undefined
          ? false
          : guarded(connecting(defaultPodUrl), connectChange());
    }
  }
  retainedNavigation.set(controller, (action, retained) =>
    guard(action, 'navigate', retained),
  );
  // A destination still being read (`later`) opens when nothing asks; a
  // confirmation then runs nothing until it is known.
  checkedNavigation.set(controller, (action, available, followsActive) =>
    available() !== 'gone'
      ? guard(action, 'navigate', undefined, available, followsActive)
      : Promise.resolve(false),
  );
  selectionDemands.set(controller, (demanded) => {
    if (demanded === selectionDemand) return;
    selectionDemand = demanded;
    if (starting && unsubscribe) publish();
  });
  accessActions.set(controller, runAccess);
  return controller;
}
const selectionDemands = new WeakMap<object, (demanded: boolean) => void>();
/**
 * Internal, for `SempodsProvider`: whether a flow demands a selected Context
 * (`TargetScreen`), so `starting` covers its first catalogue under
 * `contextSelection: 'on-demand'`. No public API.
 */
export function demandSelection(app: AppController, demanded: boolean) {
  selectionDemands.get(app)?.(demanded);
}
const callbackReasons = new Set<AccessPrompt['reason']>([
  'sign-in-failed',
  'sign-in-cancelled',
  'sharing-unchanged',
]);
type AccessAction = (
  prompt: AccessPrompt,
  action: AccessPrompt['actions'][number],
) => Promise<boolean>;
const accessActions = new WeakMap<object, AccessAction>();
/**
 * Internal, for the SDK components: runs an offered action of a prompt
 * through the controller's guarded actions; `false` when it is stale, the
 * person declined or a guard blocked it. No public executor.
 */
export function runAccessAction(
  app: AppController,
  prompt: AccessPrompt,
  action: AccessPrompt['actions'][number],
): Promise<boolean> {
  return accessActions.get(app)?.(prompt, action) ?? Promise.resolve(false);
}
export type AppController = ReturnType<typeof createAppController>;
