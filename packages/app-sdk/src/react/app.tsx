import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useState,
  useRef,
  useCallback,
  type ReactNode,
} from 'react';
import {
  createAppController,
  type AppController,
  type AppSnapshot,
  type BrowserRuntime,
  type ContextTarget,
  type LocaleOptions,
  type TargetSelection,
} from '../index.js';
import { demandSelection, targetProblem } from '../authoring/app.js';
import type { CatalogueContext } from '@sempods/client-sdk';
import type { ContextAccess } from '@sempods/client-sdk/oauth';
import type { AuthorizationRequest, CatalogueFact } from '../runtime/types.js';
import {
  filterMemories,
  type FilterMemory,
} from '../runtime/context-memory.js';
import { SdkLocaleProvider, useSdkLocale } from './locale.js';
import { ConfirmDialog, TopLayerSlot } from './confirm.js';
import { useCommands } from './commands.js';
import { knownContexts, reads } from './access-presentation.js';
import { StartupHost, useStartupCover } from './startup.js';
import {
  contextLabels,
  contextName,
  distinctName,
  podLabels,
  podName,
} from './names.js';
import { editorsOf } from '../authoring/editors.js';
const Context = createContext<{
  readonly controller: AppController;
  readonly actions: AppActions;
  readonly retainContext: () => () => void;
  /** Catalogue discovery for an explicit target; asks for no selection. */
  readonly retainDiscovery: () => () => void;
  /** An app-owned Context switch (`useContexts`) selects instead of AppAccess. */
  readonly retainSwitch: () => () => void;
  /** Where `useContextFilter` keeps its choice; absent for a custom runtime. */
  readonly filterMemory: FilterMemory | undefined;
} | null>(null);
/**
 * Whether any Context demand exists, apart from the stable owner above: a
 * demand change re-renders only the hooks that read it, not every editor host.
 */
const Demand = createContext({
  selection: false,
  discovery: false,
  switching: false,
});
/**
 * Guarded user actions for custom screens and replacement controls. Each
 * guarded action (all except `refreshContexts`, `loadContextLabels`,
 * `retryRestore` and `cancelAuthorization`) resolves `false`, discarding
 * nothing, if the connection that was active when the person was asked stops
 * being active outside a guarded action.
 */
export interface AppActions {
  /** Switch the active Pod connection; asks before leaving drafts or unconfirmed writes. */
  selectConnection(id: string): Promise<boolean>;
  /** Select one readable context of the active connection; guarded the same way. */
  selectContext(iri: string): Promise<boolean>;
  /**
   * Sign in to a Pod; omit the URL to reuse/connect the preset or sole allowed
   * Pod. With `access` it asks the Pod for exactly that named access, and signs
   * in under `signIn: 'optional'` too (see `authorize`).
   */
  connect(
    url?: string,
    options?: { readonly access?: readonly ContextAccess[] },
  ): Promise<boolean>;
  /**
   * Sign in again for an existing connection, also a remembered `signed-out`
   * one; the Pod may reuse this app's grant and return at once. For a control
   * that changes what the app may access ("Share more lists", "Change
   * access"), pass `{ intent: 'change-sharing' }`: the Pod then shows its
   * consent page even when a grant exists.
   *
   * `{ access }` asks for named access instead: the person decides about
   * exactly those Contexts and permissions, and the app keeps every grant it
   * has (see `BrowserRuntime.beginAuthorization`). `true` means that the
   * guarded action ran, not that the person approved: the returning page's
   * `startup.requestedAccess` and the connection's `reportedGrants` say more.
   */
  authorize(id: string, options?: AuthorizationRequest): Promise<boolean>;
  /**
   * Sign out on this device; does not revoke grants or delete Pod data. The
   * Pod stays listed as `signed-out` with its address unless the runtime has
   * `rememberPods: false`. `true` means the guarded action ran. If durable
   * sign-out failed, the connection retains an ended session with
   * `saved: false`; offer a retry. Signing out of a connection that is not
   * the active one asks only about drafts that may be bound to it, not about
   * the selected view's.
   */
  disconnect(id: string): Promise<boolean>;
  /**
   * Sign out if needed and forget the Pod on this device: its address and
   * remembered Context. Guarded and reported like `disconnect`.
   */
  forget(id: string): Promise<boolean>;
  /** Reload a connection's context catalogue (access facts). */
  refreshContexts(id: string): Promise<unknown>;
  /**
   * Read the labels of at most 20 explicitly named readable Contexts into
   * `catalogue.labels`, for example for a list menu; see
   * `BrowserRuntime.loadContextLabels`. Display text only; not guarded.
   */
  loadContextLabels(id: string, iris: readonly string[]): Promise<void>;
  /**
   * Restore a saved session again after its Pod was unreachable
   * (`session.restorable`); see `BrowserRuntime.retryRestore`. Not guarded.
   */
  retryRestore(id: string): Promise<void>;
  /**
   * Stay on this page instead of a sign-in or **Change access** redirect
   * that did not leave (the browser stopped it, or the person chose to stay
   * in a leave prompt), so the connection is no longer `leaving` and the
   * content works again; see `BrowserRuntime.cancelAuthorization`. The SDK
   * offers it as **Stay on this page** once a redirect takes a while. Not
   * guarded; returns whether an attempt was abandoned.
   */
  cancelAuthorization(id: string): boolean;
  /** Run local row/page navigation under the same leave policy. */
  navigate(action: () => void | Promise<void>): Promise<boolean>;
  /**
   * Select a readable Context of any signed-in connection in one guarded
   * step, with at most one leave prompt; see `TargetSelection`.
   */
  selectTarget(target: ContextTarget): Promise<TargetSelection>;
}
/** Internal: the full controller for SDK hooks and components. */
export function useController(): AppController {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  return value.controller;
}
/** Guarded actions only; read state through `useAppState`, `useConnections` and `useView`. */
export function useApp(): AppActions {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  return value.actions;
}
export function useAppState() {
  const app = useController();
  return useSyncExternalStore(app.subscribe, app.getSnapshot, app.getSnapshot);
}
/** Equal facts of one selector: the same fields, `Object.is`-equal. */
export function shallowEqual<T extends object>(a: T, b: T) {
  return (Object.keys(a) as (keyof T)[]).every((k) => Object.is(a[k], b[k]));
}
/**
 * Internal: `useAppFacts` where a provider is optional, for hooks that read
 * an explicit handle; without `SempodsProvider` it gives `fallback`.
 */
export function useOptionalAppFacts<T>(
  select: (snapshot: AppSnapshot) => T,
  fallback: T,
): T {
  const app = useContext(Context)?.controller ?? null;
  const read = () => (app ? select(app.getSnapshot()) : fallback);
  return useSyncExternalStore(app ? app.subscribe : noSubscription, read, read);
}
/**
 * Internal: the facts `select` derives from the app snapshot. The component
 * re-renders only when they change by `equal`, not on every publish.
 */
export function useAppFacts<T>(
  select: (snapshot: AppSnapshot) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const app = useController();
  const last = useRef<{ readonly value: T } | null>(null);
  const read = () => {
    const next = select(app.getSnapshot());
    // Equal facts keep their identity, so useSyncExternalStore skips the render.
    if (last.current && equal(last.current.value, next))
      return last.current.value;
    last.current = { value: next };
    return next;
  };
  return useSyncExternalStore(app.subscribe, read, read);
}
/**
 * Internal: whether no guarded change or its prompt holds writes back, as a
 * subscribed value: lanes read it from the snapshot while rendering, so a
 * hook using them renders again once a change ends.
 */
export function useWriteGate() {
  return useAppFacts((s) => !s.changing && !s.confirmingLeave);
}
/** Internal: a connection, while it reads (`reading`), and its catalogue. */
export function readingConnection(s: AppSnapshot, id: string | null) {
  const connection = s.connections.find((c) => c.id === id);
  const reading = reads(connection) ? connection : undefined;
  return { id: reading?.id ?? null, catalogue: reading?.catalogue };
}
/** Internal: the active connection, while it reads (`reading`), and its catalogue. */
export function activeCatalogue(s: AppSnapshot) {
  const { id, catalogue } = readingConnection(s, s.activeId);
  return { activeId: id, catalogue };
}
/** Pass one runtime created outside render. The provider consumes its single initializer. */
export function SempodsProvider({
  runtime,
  children,
  contextSelection = 'required',
  unloadPrompt = true,
  ...locale
}: LocaleOptions & {
  readonly runtime: BrowserRuntime;
  readonly children: ReactNode;
  /**
   * Required preserves automatic catalogues and Context-based access UI.
   * On-demand leaves Pod startup/reads catalogue-free; mounted TargetScreens
   * and explicitly opened AppAccess management demand active Context discovery.
   * Preset/remembered Contexts still require fresh readable catalogue evidence.
   * Keep fixed for the provider's lifetime: changing it replaces the controller
   * and cancels a pending leave confirmation; it is not a guarded mode switch.
   */
  readonly contextSelection?: 'required' | 'on-demand';
  /**
   * `false` keeps the browser's leave prompt away while a draft or write is
   * unsaved (see `AppControllerOptions.unloadPrompt`). Keep fixed like
   * `contextSelection`: changing it replaces the controller.
   */
  readonly unloadPrompt?: boolean;
}) {
  const owner = useMemo(() => {
    const controller = createAppController(runtime, {
      contextSelection,
      unloadPrompt,
    });
    const actions: AppActions = Object.freeze({
      selectConnection: (id: string) => controller.selectConnection(id),
      selectContext: (iri: string) => controller.selectContext(iri),
      connect: (
        url?: string,
        options?: { readonly access?: readonly ContextAccess[] },
      ) => controller.connect(url, options),
      authorize: (id: string, options?: AuthorizationRequest) =>
        controller.authorize(id, options),
      disconnect: (id: string) => controller.disconnect(id),
      forget: (id: string) => controller.forget(id),
      refreshContexts: (id: string) => runtime.loadContexts(id),
      loadContextLabels: (id: string, iris: readonly string[]) =>
        runtime.loadContextLabels(id, iris),
      retryRestore: (id: string) => runtime.retryRestore(id),
      cancelAuthorization: (id: string) => runtime.cancelAuthorization(id),
      navigate: (action: () => void | Promise<void>) =>
        controller.navigate(action),
      selectTarget: (target: ContextTarget) => controller.selectTarget(target),
    });
    return { controller, actions, filterMemory: filterMemories.get(runtime) };
  }, [runtime, contextSelection, unloadPrompt]);
  const [demands, setDemands] = useState(0);
  const retainContext = useRetain(setDemands);
  const [discoveries, setDiscoveries] = useState(0);
  const retainDiscovery = useRetain(setDiscoveries);
  const [switches, setSwitches] = useState(0);
  const retainSwitch = useRetain(setSwitches);
  // Only whether any demand exists reaches consumers: another retain or
  // release does not re-render every SDK hook.
  const selection = demands > 0;
  const discovery = discoveries > 0;
  const switching = switches > 0;
  const value = useMemo(
    () => ({ ...owner, retainContext, retainDiscovery, retainSwitch }),
    [owner, retainContext, retainDiscovery, retainSwitch],
  );
  const demand = useMemo(
    () => ({ selection, discovery, switching }),
    [selection, discovery, switching],
  );
  const app = owner.controller;
  // Before start, so the first startup snapshot already knows the demand.
  useLayoutEffect(() => {
    demandSelection(app, selection);
  }, [app, selection]);
  useEffect(() => {
    app.start();
    return () => app.stop();
  }, [app]);
  return (
    <SdkLocaleProvider {...locale}>
      <Context.Provider value={value}>
        <Demand.Provider value={demand}>
          {/* Before the content, so its container exists when the content's
              AppStartup first renders into it. */}
          <StartupHost />
          <GuardedContent>{children}</GuardedContent>
          {/* Also above an app dialog that is already open (#264). */}
          <TopLayerSlot>
            <LeaveConfirmation />
            <SlowRedirect />
          </TopLayerSlot>
        </Demand.Provider>
      </Context.Provider>
    </SdkLocaleProvider>
  );
}
function GuardedContent({ children }: { readonly children: ReactNode }) {
  // Behind the startup screen the content stays mounted, inert and hidden
  // from assistive technology, as behind the gate.
  const covered = useStartupCover();
  const { changing, confirmingLeave, leaving } = useAppFacts(
    (s) => ({
      changing: s.changing,
      confirmingLeave: s.confirmingLeave,
      // The page is navigating to a sign-in, the selected Pod's or
      // another's: the content stays as it was, but starts nothing more.
      leaving: s.connections.some((c) => c.session.kind === 'leaving'),
    }),
    shallowEqual,
  );
  // An app overlay that opens marks this page `inert` outside the overlay and
  // the SDK's top-layer slots. The outer element takes that mark, so it never
  // meets the inner one that React sets and clears with the guarded state.
  return (
    <div style={{ display: 'contents' }}>
      <div
        inert={changing || confirmingLeave || leaving || covered}
        style={{ display: 'contents' }}
      >
        {children}
      </div>
    </div>
  );
}
export function useConnections() {
  return useAppState().connections;
}
const selectView = (s: AppSnapshot) => s.view;
/** The selected Context's view; re-renders only when the view changes. */
export function useView() {
  return useAppFacts(selectView);
}
const none = Object.freeze({
  current: false,
  read: false,
  write: false,
  catalogue: 'unknown' as const,
  revision: 0,
});
const noSubscription = () => () => {};
/** A counted demand: retaining returns its own idempotent release. */
function useRetain(set: (change: (count: number) => number) => void) {
  return useCallback(() => {
    set((count) => count + 1);
    let current = true;
    return () => {
      if (!current) return;
      current = false;
      set((count) => count - 1);
    };
  }, [set]);
}
/**
 * Internal Context demand, independent of whether a BoundView already exists.
 * TargetScreen asks AppAccess for a selected Context; open management only
 * for discovery (`useContextDiscovery`).
 */
export function useContextDemand(active: boolean) {
  const value = useDemand(active, 'selection');
  const demand = useContext(Demand);
  return value.mode === 'required' || active || demand.selection;
}
/**
 * Internal catalogue discovery for an explicit target (`useContextEditor`):
 * it asks for no selected Context, so AppAccess offers no chooser for it, yet
 * still shows a failed catalogue with its retry.
 */
export function useContextDiscovery(active: boolean) {
  useDemand(active, 'discovery');
}
/** Internal: whether an explicit target currently demands catalogue discovery. */
export function useDiscoveryDemand() {
  return useContext(Demand).discovery;
}
/** Internal: whether the app renders its own Context switch (`useContexts`). */
export function useSwitchDemand() {
  return useContext(Demand).switching;
}

/** A readable Context as an app's switch shows it. */
export interface ContextChoice {
  readonly iri: string;
  /** Its label, else a readable last path segment; duplicates add the IRI. */
  readonly name: string;
  /**
   * Unique within its Pod: `contextLabel`, plus ` · qualifier` when that
   * repeats there. Never adds the Pod. Display only.
   */
  readonly label: string;
  /**
   * Its label, else its readable last path segment, without any
   * disambiguation; it may repeat within a Pod. Display only.
   */
  readonly contextLabel: string;
  /**
   * Only when the composed label would repeat within its Pod: the readable
   * last segment, else the path below the Pod, else the exact IRI.
   */
  readonly qualifier?: string;
  /** Whether this app may change data there, not only read it. */
  readonly writable: boolean;
}
/**
 * The readable Contexts of the active connection for an app-owned switch, such
 * as a list switch in the header. It loads the catalogue in both modes, reads
 * the labels of up to 20 Contexts once, and keeps known Contexts during a
 * reload. Without a remembered or preset Context it selects one itself, the
 * first writable, else the first readable, so `AppAccess` offers no chooser of
 * its own unless a kept selection loses access; management lists every readable
 * Context with its access. `select` runs under the leave policy and resolves
 * `false` when refused or not selectable.
 */
export function useContexts() {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  useDemand(true, 'discovery');
  const { retainSwitch, actions } = value;
  useEffect(() => retainSwitch(), [retainSwitch]);
  const { connection, preset, signIn } = useAppFacts(
    (s) => ({
      connection: s.connections.find((c) => c.id === s.activeId),
      preset: s.preset,
      signIn: s.signIn,
    }),
    shallowEqual,
  );
  const reading = reads(connection) ? connection : undefined;
  const catalogue = reading?.catalogue;
  // An exact preset keeps the app in its one Context.
  const fixed =
    preset?.podUrl === connection?.podUrl ? preset?.contextIri : undefined;
  const contexts = useMemo(
    () =>
      contextChoices(
        knownContexts(catalogue),
        catalogue,
        fixed,
        connection?.podUrl,
      ),
    [catalogue, fixed, connection?.podUrl],
  );
  const id = reading?.id ?? null;
  const selectedIri = reading?.selectedContext ?? null;
  // Labels for the names, once per set of Contexts (display text only).
  const labelled =
    catalogue?.kind === 'ready'
      ? contexts
          .slice(0, 20)
          .map((entry) => entry.iri)
          .join(' ')
      : '';
  useEffect(() => {
    if (id && labelled)
      void actions.loadContextLabels(id, labelled.split(' ')).catch(() => {});
  }, [actions, id, labelled]);
  // The runtime already chose a remembered or preset Context when it could.
  const fallback =
    catalogue?.kind === 'ready' && !selectedIri
      ? (contexts.find((entry) => entry.writable) ?? contexts[0])?.iri
      : undefined;
  useEffect(() => {
    if (fallback) void actions.selectContext(fallback).catch(() => {});
  }, [actions, fallback]);
  const select = useCallback(
    async (iri: string) => {
      if (iri === selectedIri) return true;
      try {
        return await actions.selectContext(iri);
      } catch {
        return false;
      }
    },
    [actions, selectedIri],
  );
  const retry = useCallback(async () => {
    if (id) await actions.refreshContexts(id).catch(() => {});
  }, [actions, id]);
  const { error } = useSdkLocale();
  // A failure before the Pod's consent page, kept for its connection only.
  const [shareFailure, setShareFailure] = useState<{
    readonly id: string;
    readonly cause: unknown;
  } | null>(null);
  const share = useCallback(async () => {
    if (!id || signIn === 'none') return false;
    setShareFailure(null);
    try {
      return await actions.authorize(id, { intent: 'change-sharing' });
    } catch (cause) {
      setShareFailure({ id, cause });
      return false;
    }
  }, [actions, id, signIn]);
  return {
    contexts,
    selected: contexts.find((entry) => entry.iri === selectedIri) ?? null,
    select,
    /** Reading (signed in, or without a token), but no Contexts known yet. */
    loading:
      reading !== undefined &&
      !knownContexts(catalogue) &&
      catalogue?.kind !== 'failed',
    /** The catalogue failed; known Contexts may still show. */
    failed: catalogue?.kind === 'failed',
    retry,
    /**
     * Whether `share` has a connection to ask: one that reads, where the app
     * signs in at all (not under `signIn: 'none'`). Without a session,
     * sharing signs in. It does not follow transient state: an own control
     * also stays disabled while `changing` or `confirmingLeave`, and until
     * `startup.storage` is `'durable'`.
     */
    canShare: id !== null && signIn !== 'none',
    /**
     * Asks the Pod to share more Contexts with this app: its consent page
     * opens (also when a grant exists), and the catalogue reloads on return.
     * Runs under the leave policy. Never rejects: `false` means the page did
     * not leave, because the person declined, another change was running or
     * it failed before the Pod. Only a failure without a leave question
     * reaches `shareProblem`; after a confirmed one, the SDK's confirmation
     * reports it.
     */
    share,
    /**
     * Why the last `share` failed before reaching the Pod, in the UI language;
     * `null` when it was declined or reported by the leave confirmation.
     */
    shareProblem:
      shareFailure && shareFailure.id === id ? error(shareFailure.cause) : null,
  };
}
/** What `useContexts` returns. */
export type ContextList = ReturnType<typeof useContexts>;

/** The readable Contexts of one catalogue as a switch names them. */
function contextChoices(
  known: readonly CatalogueContext[] | undefined,
  catalogue: CatalogueFact | undefined,
  fixed: string | undefined,
  podUrl: string | undefined,
): ContextChoice[] {
  const readable = (known ?? []).filter(
    (entry) => entry.readable && (!fixed || entry.iri === fixed),
  );
  const labels = catalogue?.kind !== 'unknown' ? catalogue?.labels : undefined;
  const iris = readable.map((entry) => entry.iri);
  const label = (iri: string) => contextName(iri, labels);
  // Equal labels add the short name ("Tasks · work"); names that are still
  // equal after that, whatever made them so, add the IRI.
  const candidate = new Map(
    iris.map((iri) => {
      const plain = contextName(iri, undefined);
      const shared = iris.some(
        (other) => other !== iri && label(other) === label(iri),
      );
      return [
        iri,
        shared && label(iri) !== plain
          ? `${label(iri)} · ${plain}`
          : label(iri),
      ];
    }),
  );
  const parts = contextLabels(iris, label, podUrl);
  return readable.map((entry) => ({
    iri: entry.iri,
    // The 0.8.0 name, kept as it was.
    name: distinctName(entry.iri, iris, (iri) => candidate.get(iri)!),
    ...parts.get(entry.iri)!,
    writable: entry.writable,
  }));
}

/**
 * A readable Context of one connection in `usePodContexts`; as a
 * `ContextTarget` it can be passed to `select` itself.
 */
export interface PodContextChoice extends ContextChoice, ContextTarget {
  /** Its group's `label`, for a standalone choice or two-line trigger. Display only. */
  readonly podLabel: string;
  /** Exact Pod address for details; never derive a target from display labels. */
  readonly podUrl: string;
  readonly connectionId: string;
  /** The same as `iri`. */
  readonly contextIri: string;
  /** Stable across renders, for React keys: connection and Context. */
  readonly key: string;
  /**
   * Whether `select` can choose it now: signed in with the required access,
   * a loaded catalogue lists it as readable, and an exact preset allows it.
   * Entries kept during a reload or after a failed one are not selectable.
   */
  readonly selectable: boolean;
}
/** One connection in `usePodContexts`, with its own state and retry. */
export interface PodContextGroup {
  readonly connectionId: string;
  readonly podUrl: string;
  /** `podNames[podUrl]`, else the address without its scheme. */
  readonly name: string;
  /**
   * The configured Pod name as given, else host and decoded path without the
   * scheme and a terminal slash; the exact `podUrl` where that fallback would
   * equal another Pod's label. Display only.
   */
  readonly label: string;
  /**
   * The session when the connection does not read (`signed-out`,
   * `restoring`, `leaving`, `ended`), else its catalogue (`unknown`,
   * `loading`, `ready`, `failed`); a renewing session, and a connection
   * reading without a token (`Connection.reading`), report their catalogue.
   * An ended or restoring connection is not an empty one.
   */
  readonly status:
    | 'signed-out'
    | 'restoring'
    | 'leaving'
    | 'ended'
    | 'unknown'
    | 'loading'
    | 'ready'
    | 'failed';
  /** Its saved session can be restored again (`retry`). */
  readonly restorable?: true;
  /** Readable Contexts, also those kept while reloading or after a failure. */
  readonly choices: readonly PodContextChoice[];
  /** Restores a restorable session, else reloads the catalogue. Not guarded. */
  retry(): Promise<void>;
}
/** What `usePodContexts` returns. */
export interface PodContextList {
  readonly pods: readonly PodContextGroup[];
  /** Every group's choices, in connection order. */
  readonly choices: readonly PodContextChoice[];
  /** The active connection's selected Context, when it is listed. */
  readonly selected: PodContextChoice | null;
  /** `useApp().selectTarget`: one guarded switch, at most one prompt. */
  select(target: ContextTarget): Promise<TargetSelection>;
}

/**
 * The readable Contexts of every connection for one app-owned chooser, such
 * as "Shopping · alice" and "Shopping · bob". It discovers each signed-in
 * connection's catalogue in both modes, reads the labels of up to 20
 * Contexts per Pod once (not again on token renewal), keeps known entries
 * during a reload and after a failure, and names equal names across Pods by
 * their Pod. Unlike `useContexts` it never selects a Context by itself; a
 * remembered or preset one is restored by the runtime. `AppAccess` offers no
 * chooser of its own while this is mounted; to only name Contexts, use
 * `useContextSources`.
 */
export function usePodContexts(
  options: { readonly podNames?: Readonly<Record<string, string>> } = {},
): PodContextList {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  const { retainSwitch, actions } = value;
  const { pods, choices, connections, activeId } = usePodChoices(options);
  // Only a chooser takes the selection over from AppAccess.
  useEffect(() => retainSwitch(), [retainSwitch]);
  const active = connections.find((c) => c.id === activeId);
  const selected =
    choices.find(
      (c) => c.connectionId === activeId && c.iri === active?.selectedContext,
    ) ?? null;
  return { pods, choices, selected, select: actions.selectTarget };
}

/**
 * The facts of `usePodContexts` without its chooser: catalogue discovery of
 * every signed-in connection (no selection demand), the bounded label reads
 * and the names. `usePodContexts` adds the switch; `useContextSources` only
 * reads.
 */
function usePodChoices(options: {
  readonly podNames?: Readonly<Record<string, string>>;
}) {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  useDemand(true, 'discovery');
  const { actions } = value;
  const { connections, activeId, preset } = useAppFacts(
    (s) => ({
      connections: s.connections,
      activeId: s.activeId,
      preset: s.preset,
    }),
    shallowEqual,
  );
  const { podNames } = options;
  const names = podNames ? JSON.stringify(podNames) : '';
  const pods = useMemo(() => {
    const groups = connections.map((connection) => {
      // Signed in, or reading without a token.
      const signedIn = connection.reading !== null;
      const catalogue = signedIn ? connection.catalogue : undefined;
      const fixed =
        preset?.podUrl === connection.podUrl ? preset.contextIri : undefined;
      // A failed reload keeps what was known, as a reload does.
      const known =
        catalogue && catalogue.kind !== 'unknown'
          ? catalogue.contexts
          : undefined;
      return {
        connection,
        status: signedIn
          ? connection.catalogue.kind
          : (connection.session.kind as PodContextGroup['status']),
        name: podName(connection.podUrl, podNames),
        choices: contextChoices(known, catalogue, fixed, connection.podUrl),
      };
    });
    // Names still equal across Pods add the Pod's name.
    const all = groups.flatMap((g) => g.choices.map((c) => c.name));
    const labels = podLabels(
      groups.map((g) => g.connection.podUrl),
      podNames,
    );
    return groups.map(({ connection, status, name, choices }, i) => ({
      connectionId: connection.id,
      podUrl: connection.podUrl,
      name,
      label: labels[i]!,
      status,
      ...('restorable' in connection.session && connection.session.restorable
        ? { restorable: true as const }
        : {}),
      choices: choices.map((choice): PodContextChoice => ({
        ...choice,
        podLabel: labels[i]!,
        podUrl: connection.podUrl,
        name:
          all.filter((n) => n === choice.name).length > 1
            ? `${choice.name} · ${name}`
            : choice.name,
        connectionId: connection.id,
        contextIri: choice.iri,
        key: `${connection.id}\n${choice.iri}`,
        selectable:
          targetProblem(connections, preset, {
            connectionId: connection.id,
            contextIri: choice.iri,
          }) === null,
      })),
      retry: async () => {
        try {
          if (
            'restorable' in connection.session &&
            connection.session.restorable
          )
            await actions.retryRestore(connection.id);
          else await actions.refreshContexts(connection.id);
        } catch {
          // The group's status shows the outcome.
        }
      },
    }));
    // `names` stands for `podNames`, which callers often pass inline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections, preset, names, actions]);
  // Discover every signed-in connection without a catalogue yet.
  const undiscovered = pods
    .filter((g) => g.status === 'unknown')
    .map((g) => g.connectionId)
    .join(' ');
  useEffect(() => {
    for (const id of undiscovered ? undiscovered.split(' ') : [])
      void actions.refreshContexts(id).catch(() => {});
  }, [actions, undiscovered]);
  // Labels once per Pod and set of Contexts, never keyed by the session's
  // renewal: the runtime's cache decides what an identity change refreshes.
  const labelled = pods
    .filter((g) => g.status === 'ready' && g.choices.length > 0)
    .map(
      (g) =>
        g.connectionId +
        '\t' +
        g.choices
          .slice(0, 20)
          .map((c) => c.iri)
          .join(' '),
    )
    .join('\n');
  useEffect(() => {
    for (const line of labelled ? labelled.split('\n') : []) {
      const [id, iris] = line.split('\t') as [string, string];
      void actions.loadContextLabels(id, iris.split(' ')).catch(() => {});
    }
  }, [actions, labelled]);
  const choices = useMemo(() => pods.flatMap((g) => g.choices), [pods]);
  return { pods, choices, connections, activeId, preset };
}
/** Where a row was read: its Context, and its connection unless the active one. */
export interface ContextSourceRef {
  readonly context: string;
  /** The connection it was read through; omitted, the active one. */
  readonly connection?: string;
}
/** A listed Context named as the source of a row. Display only. */
export interface ContextSource extends PodContextChoice {
  /**
   * The identity a view shows: `label` while one connection is listed,
   * `label · podLabel` on every source once more are listed, as the
   * `ContextSwitch` trigger names the selection.
   */
  readonly text: string;
  /**
   * A decorative index from 0 to 7, not a colour. It comes from `podUrl` and
   * `contextIri`, and up to eight Contexts of one Pod get different indexes.
   * Sorting, labels, write access and a reload do not change it. A Context
   * that the Pod starts or stops listing (sharing changed, or the last
   * connection listing it signed out) can move another one whose index it
   * collides with.
   */
  readonly tint: number;
}
/** What `useContextSources` returns. */
export interface ContextSourceList {
  readonly pods: readonly PodContextGroup[];
  /** Every group's choices as sources, in connection order. */
  readonly choices: readonly ContextSource[];
  /** The listed source of a row, or `null` while its Pod has not listed it. */
  of(ref: ContextSourceRef): ContextSource | null;
  /**
   * Whether a row's Context can be read, as far as is known. `listed` when
   * `of` names its source. `unlisted` when the last catalogue the connection
   * read (also one kept while it reloads or after a failed reload) does not
   * list it as readable, or an exact preset leaves it out, or the connection
   * no longer reads and cannot be restored, or is gone. `unknown` while that
   * is not known yet: no catalogue was read so far, the session restores, is
   * leaving or ended `restorable`, or the row names no connection while none
   * is active.
   */
  listing(ref: ContextSourceRef): 'listed' | 'unlisted' | 'unknown';
}

/**
 * Names where rows come from, in a view that combines Contexts or Pods,
 * without choosing a Context: unlike `usePodContexts` it offers no `select`,
 * and `AppAccess` keeps its own chooser where a Context flow needs one. It
 * reads what `usePodContexts` reads (each signed-in connection's catalogue,
 * also on demand, and the labels of up to 20 Contexts per Pod, shared with
 * every other reader) and nothing else. Call it once per screen and look rows
 * up with `of`. Pass the same `podNames` as the app's `ContextSwitch`.
 */
export function useContextSources(
  options: { readonly podNames?: Readonly<Record<string, string>> } = {},
): ContextSourceList {
  const { pods, connections, activeId, preset } = usePodChoices(options);
  // Tints follow the Contexts each Pod lists, whatever their labels, order,
  // write access or state; connections to the same Pod share one listing.
  const known = connections
    .map((connection) => {
      const catalogue =
        connection.reading !== null ? connection.catalogue : undefined;
      const contexts =
        catalogue && catalogue.kind !== 'unknown'
          ? (catalogue.contexts ?? [])
          : [];
      return `${connection.podUrl}\t${contexts.map((c) => c.iri).join(' ')}`;
    })
    .join('\n');
  const tints = useMemo(
    () =>
      podTints(
        (known ? known.split('\n') : []).map((line) => {
          const [podUrl, iris] = line.split('\t') as [string, string];
          return { podUrl, iris: iris ? iris.split(' ') : [] };
        }),
      ),
    [known],
  );
  const withPod = pods.length > 1;
  const choices = useMemo(
    () =>
      pods.flatMap((pod) =>
        pod.choices.map((choice): ContextSource => ({
          ...choice,
          text: withPod ? `${choice.label} · ${choice.podLabel}` : choice.label,
          tint:
            tints.get(`${choice.podUrl}\n${choice.contextIri}`) ??
            preferredTint(choice.podUrl, choice.contextIri),
        })),
      ),
    [pods, tints, withPod],
  );
  const of = useMemo(() => {
    const byKey = new Map(choices.map((choice) => [choice.key, choice]));
    return (ref: ContextSourceRef) =>
      byKey.get(`${ref.connection ?? activeId}\n${ref.context}`) ?? null;
  }, [choices, activeId]);
  const listing = useMemo(() => {
    const byId = new Map(connections.map((c) => [c.id, c]));
    return (ref: ContextSourceRef): 'listed' | 'unlisted' | 'unknown' => {
      if (of(ref)) return 'listed';
      const id = ref.connection ?? activeId;
      if (id === null) return 'unknown';
      const connection = byId.get(id);
      if (!connection) return 'unlisted';
      // An exact preset leaves every other Context of its Pod out, whatever
      // the catalogue says or whether it was read.
      if (
        preset?.contextIri !== undefined &&
        preset.podUrl === connection.podUrl &&
        preset.contextIri !== ref.context
      )
        return 'unlisted';
      if (connection.reading === null) {
        const { session } = connection;
        // A restorable session ended only because the Pod or storage was
        // unavailable; it is not a sign-out.
        return session.kind === 'restoring' ||
          session.kind === 'leaving' ||
          ('restorable' in session && session.restorable)
          ? 'unknown'
          : 'unlisted';
      }
      // A catalogue read once stays known while it reloads or failed.
      const { catalogue } = connection;
      return catalogue.kind !== 'unknown' && catalogue.contexts
        ? 'unlisted'
        : 'unknown';
    };
  }, [connections, activeId, preset, of]);
  return { pods, choices, of, listing };
}

/** What `useContextFilter` returns; `ContextSwitch` takes it as `filter`. */
export interface ContextFilter {
  /** The Contexts to choose from, to name rows with (`useContextSources`). */
  readonly sources: ContextSourceList;
  /** The one Context shown; `null` while all are, or while `waiting`. */
  readonly chosen: ContextSource | null;
  /**
   * One Context is chosen, but its Pod still restores its session or loads its
   * Contexts, as after a reload: show that the view is loading, not all rows.
   */
  readonly waiting: boolean;
  /**
   * The chosen Context could not be read any more, so the view shows all
   * again. Until the next choice; `ContextSwitch` says it.
   */
  readonly gone: boolean;
  /** Shows one Context, or all of them (`null`). Selects nothing. */
  choose(target: ContextTarget | null): void;
  /**
   * Whether the view shows a row: every list, count and bulk action uses it.
   * With one Context chosen, only its rows. With all, every row whose Context
   * is not known to be unreadable (`sources.listing`).
   */
  shows(row: ContextSourceRef): boolean;
}

/** While a connection has one of these, its Contexts are still to come. */
const pending: readonly PodContextGroup['status'][] = [
  'restoring',
  'leaving',
  'unknown',
  'loading',
];

/**
 * A view-only choice for a view that combines Contexts or Pods: all of them,
 * or one. It only filters: it selects no Context and no Pod, asks no draft
 * question and leaves `AppAccess` its chooser, so the write target stays as it
 * is until an operation needs one. Reads what `useContextSources` reads; pass
 * the same `podNames`.
 *
 * The choice starts with all and is remembered on this device like the
 * selected Context (`preferences`), a tab's own first. When the chosen Context
 * cannot be read any more (access lost, its Pod signed out, unreachable or
 * removed), the view returns to all, never to another Context, and stays there
 * if it comes back (`gone`). A Context the Pod no longer shares is forgotten;
 * one whose Pod is only signed out or unreachable is tried again at the next
 * start. One of a Pod listed in this page only (`rememberPods: false`) is
 * not remembered. Each call holds its own choice: call it once and pass it down.
 */
export function useContextFilter(
  options: { readonly podNames?: Readonly<Record<string, string>> } = {},
): ContextFilter {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  const { filterMemory } = value;
  const sources = useContextSources(options);
  const { started, complete, activeId } = useAppFacts(
    (s) => ({
      // Before that, the connections are not known yet.
      started: s.startup !== undefined || s.startupError !== undefined,
      // Without the saved sessions, a missing connection may still exist.
      complete: s.startup?.storage === 'durable' || s.signIn === 'none',
      activeId: s.activeId,
    }),
    shallowEqual,
  );
  const [choice, setChoice] = useState<ContextTarget | null>(
    () => filterMemory?.recall() ?? null,
  );
  /** The choice that went away, and whether its Pod no longer lists it. */
  const [gone, setGone] = useState<
    (ContextTarget & { readonly unlisted: boolean }) | null
  >(null);
  const chosen = choice
    ? sources.of({
        connection: choice.connectionId,
        context: choice.contextIri,
      })
    : null;
  if (choice && !chosen && started) {
    const status = sources.pods.find(
      (pod) => pod.connectionId === choice.connectionId,
    )?.status;
    if (!status || !pending.includes(status)) {
      setChoice(null);
      setGone({
        ...choice,
        unlisted: status === 'ready' || (!status && complete),
      });
    }
  }
  useEffect(() => {
    if (gone?.unlisted) filterMemory?.forget(gone);
  }, [filterMemory, gone]);
  const choose = useCallback(
    (target: ContextTarget | null) => {
      const next = target && {
        connectionId: target.connectionId,
        contextIri: target.contextIri,
      };
      setGone(null);
      setChoice(next);
      filterMemory?.remember(next);
    },
    [filterMemory],
  );
  return {
    sources,
    chosen,
    waiting: choice !== null && chosen === null,
    gone: gone !== null,
    choose,
    shows: (row) =>
      choice
        ? (row.connection ?? activeId) === choice.connectionId &&
          row.context === choice.contextIri
        : sources.listing(row) !== 'unlisted',
  };
}

/**
 * The tints of every listed Context, keyed by Pod address and Context IRI.
 * Connections to the same Pod share one listing: the union of theirs.
 */
export function podTints(
  listings: readonly {
    readonly podUrl: string;
    readonly iris: readonly string[];
  }[],
): ReadonlyMap<string, number> {
  const listed = new Map<string, Set<string>>();
  for (const { podUrl, iris } of listings) {
    const set = listed.get(podUrl) ?? new Set<string>();
    for (const iri of iris) set.add(iri);
    listed.set(podUrl, set);
  }
  const map = new Map<string, number>();
  for (const [podUrl, iris] of listed)
    for (const [iri, tint] of sourceTints(podUrl, [...iris]))
      map.set(`${podUrl}\n${iri}`, tint);
  return map;
}
/** Tint slots; tints repeat only beyond eight Contexts of one Pod. */
const TINTS = 8;
/** A Context's own slot: FNV-1a over Pod and Context, then a final mix. */
function preferredTint(podUrl: string, contextIri: string) {
  const identity = `${podUrl}\n${contextIri}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < identity.length; i++) {
    hash ^= identity.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Addresses that differ only at their end still land apart.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % TINTS;
}
/**
 * The slots of one Pod's Contexts: each takes its own slot, or the next free
 * one when a Context earlier in IRI order holds it. Once all eight are taken,
 * the next Contexts start afresh, so slots repeat only beyond eight.
 */
export function sourceTints(
  podUrl: string,
  iris: readonly string[],
): ReadonlyMap<string, number> {
  const tints = new Map<string, number>();
  let taken = new Set<number>();
  for (const iri of [...new Set(iris)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (taken.size === TINTS) taken = new Set();
    let slot = preferredTint(podUrl, iri);
    while (taken.has(slot)) slot = (slot + 1) % TINTS;
    taken.add(slot);
    tints.set(iri, slot);
  }
  return tints;
}

function useDemand(active: boolean, kind: 'selection' | 'discovery') {
  const value = useContext(Context);
  if (!value) throw new Error('SempodsProvider is required.');
  // Only the facts used here: a token renewal or another connection's
  // catalogue does not re-render the host.
  const { mode, id, undiscovered } = useAppFacts(
    (s) => ({
      mode: s.contextSelection,
      id: s.activeId,
      // Reading (signed in, also while renewing, or without a token) with
      // no catalogue requested yet.
      undiscovered: activeCatalogue(s).catalogue?.kind === 'unknown',
    }),
    shallowEqual,
  );
  const retain =
    kind === 'selection' ? value.retainContext : value.retainDiscovery;
  useEffect(() => (active ? retain() : undefined), [active, retain]);
  useEffect(() => {
    if (active && mode === 'on-demand' && id && undiscovered)
      void value.actions.refreshContexts(id).catch(() => {});
  }, [active, mode, id, undiscovered, value.actions]);
  return { mode };
}
/** Context-view access for the active connection, in both modes; Pod readers have their own snapshot. */
export function useWorkflowAccess() {
  const { view, connections, activeId } = useAppState();
  const access = useSyncExternalStore(
    view?.subscribe ?? noSubscription,
    view?.getSnapshot ?? (() => none),
    view?.getSnapshot ?? (() => none),
  );
  const connection = connections.find((c) => c.id === activeId);
  return {
    ...access,
    connection,
    features:
      connection?.requestedScopes.map((scope) => ({
        scope,
        grant:
          connection.session.kind === 'active' ||
          connection.session.kind === 'renewing'
            ? connection.grantedScopes.includes(scope)
              ? ('granted' as const)
              : ('missing' as const)
            : ('unknown' as const),
        required: connection.requiredScopes.includes(scope),
      })) ?? [],
  };
}
/** Asks before a guarded transition discards a draft or unresolved write. */
function LeaveConfirmation() {
  const app = useController();
  const { confirmingLeave, unconfirmedLeave } = useAppState();
  const m = useSdkLocale().messages.controls;
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(confirmingLeave);
  if (asked !== confirmingLeave) {
    setAsked(confirmingLeave);
    if (confirmingLeave) setFailed(false);
  }
  if (!confirmingLeave) return failed ? <p role="alert">{m.failure}</p> : null;
  return (
    <ConfirmDialog
      open
      ui="leave"
      title={m.leaveTitle}
      cancel={m.stay}
      confirm={m.leave}
      onCancel={() => app.cancelLeave()}
      onConfirm={() => {
        void app.confirmLeave().catch(() => setFailed(true));
      }}
    >
      <p>{unconfirmedLeave ? m.leaveUnconfirmed : m.leaveBody}</p>
      {failed && <p role="alert">{m.failure}</p>}
    </ConfirmDialog>
  );
}

/** How long a Pod's redirect may take before the page offers to stay. */
const SLOW_REDIRECT = 3000;

/**
 * A Pod's sign-in that has not opened after a while: the browser stopped the
 * navigation, or the person stayed in a leave prompt, and the content stays
 * inert while the connection is `leaving`. The person may stay on this page
 * (`cancelAuthorization`), which keeps the drafts, or keep waiting.
 */
function SlowRedirect() {
  const actions = useApp();
  const { messages } = useSdkLocale();
  const m = messages.controls;
  const leaving = useAppFacts((s) =>
    s.connections
      .filter((c) => c.session.kind === 'leaving')
      .map((c) => c.id)
      .join(' '),
  );
  // The redirect the question is about, and how often the person waited on.
  const [asked, setAsked] = useState<string | null>(null);
  const [waits, setWaits] = useState(0);
  // A redirect that ended (it left, came back or stayed) is no longer asked
  // about: the next one waits its own while.
  if (!leaving && asked !== null) setAsked(null);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setAsked(leaving), SLOW_REDIRECT);
    return () => clearTimeout(timer);
  }, [leaving, waits]);
  if (!leaving || asked !== leaving) return null;
  return (
    <ConfirmDialog
      open
      ui="slow-redirect"
      title={m.leaving ?? m.loading}
      cancel={m.stayHere ?? m.cancel}
      confirm={m.keepWaiting ?? m.acknowledge}
      onCancel={() => {
        setAsked(null);
        for (const id of leaving.split(' ')) actions.cancelAuthorization(id);
      }}
      onConfirm={() => {
        setAsked(null);
        setWaits((count) => count + 1);
      }}
    >
      <p>{m.leavingSlow}</p>
    </ConfirmDialog>
  );
}

/**
 * Demand discovery before a view exists, then retain the screen through
 * same-target recovery. Renders nothing until the controller exposes a view,
 * which it does only once startup settles.
 */
export function TargetScreen({ children }: { readonly children: ReactNode }) {
  useContextDemand(true);
  const view = useView();
  return view ? <Fragment key={view.key}>{children}</Fragment> : null;
}

/**
 * Row selection is local and resets on target changes or remount. Selecting the
 * same resource after a remount reclaims its controller-retained editor without
 * discarding that draft or review. Other leave guards and pending writes still
 * apply; selecting another resource or closing remains guarded.
 */
export function useSelection<T = string>() {
  const app = useController();
  const view = useView();
  const [state, setState] = useState({ view, selected: null as T | null });
  if (state.view !== view) setState({ view, selected: null });
  const { select } = useCommands([app, view], {
    select: (selected: T | null) => {
      if (!view || app.getSnapshot().view !== view)
        return Promise.resolve(false);
      if (state.view === view && Object.is(state.selected, selected))
        return Promise.resolve(true);
      const choose = () => {
        if (app.getSnapshot().view === view) setState({ view, selected });
      };
      return state.selected === null && typeof selected === 'string'
        ? editorsOf(app).reopen(view, selected, choose)
        : app.navigate(choose);
    },
  });
  return { selected: state.view === view ? state.selected : null, select };
}
