import { anonymousPod, ToolError } from './transport.js';
import {
  define,
  iri,
  pageRead,
  ReadError,
  validate,
  type Definition,
  type Args,
} from './schema.js';
import { bindingsFor, describeBindings, profileTool } from './profile.js';
import {
  currentView,
  describeView,
  publicSource,
  podBase,
  type Selection,
  type WebMcpView,
  type PublicPod,
} from './view.js';

export {
  describeReadingProfile,
  type ProfileBinding,
  type ProfileFilter,
  type ReadingProfile,
} from './profile.js';
export type { Selection, WebMcpView, PublicPod } from './view.js';

/** Only the listed public HTTPS Pods can receive anonymous requests.
 * Enable describe_pod explicitly or let the presence of a profile enable it. */
export interface WebMcpConfig {
  publicPods: readonly (string | PublicPod)[];
  timeZone?: string;
  describePod?: boolean;
}

type ProfileCall = 'default' | 'current' | 'filtered' | 'overview';

/** The host supplies a fresh selection for each call and optionally handles navigation.
 * onCall reports only tool names, destinations, outcome and profile selection mode. */
export interface WebMcpPage {
  view?: () => WebMcpView | undefined;
  /** Abort on a screen change to cancel describe_view, describe_pod and
   * pending navigation checks. Pod reads follow the call and registration
   * lifetimes. Check the signal before navigating. */
  viewSignal?: () => AbortSignal;
  show?: (
    selection: Selection,
    signal: AbortSignal,
  ) => boolean | Promise<boolean>;
  onCall?: (
    name: string,
    pods: string[],
    ok: boolean,
    failedPods: string[],
    profileCall?: ProfileCall,
  ) => void;
}

type Tool = Definition & {
  annotations: { readOnlyHint: boolean; untrustedContentHint: true };
  execute: (args: Args, options: { signal: AbortSignal }) => Promise<object>;
};
type Manager = {
  registerTool(
    tool: Tool,
    options: { signal: AbortSignal },
  ): void | Promise<void>;
};

function manager() {
  if (typeof document === 'undefined') return;
  const modern = (globalThis as { toolManager?: Manager }).toolManager;
  if (modern?.registerTool) return modern;
  return (document as Document & { modelContext?: Manager }).modelContext;
}

/** Reusable client for hosts that manage screen lifetimes. register resolves false
 * without WebMCP, rejects on discovery or registration failure, and releases tools
 * when lifetime aborts. getResource is an explicit host read independent of registration. */
export function createWebMcp(config: WebMcpConfig) {
  const sources = config.publicPods.map(publicSource);
  const clients = new Map(
    sources.map((source) => [
      source.pod,
      { ...source, ...anonymousPod(source.pod) },
    ]),
  );
  if (!clients.size || clients.size !== sources.length)
    throw new TypeError('Configure distinct public Pods.');
  const pods = [...clients.keys()];
  const publicSources = sources.map((s) => s.info);
  const hasProfileTool =
    config.describePod ?? sources.some((s) => s.profiles.length > 0);

  async function register(page: WebMcpPage, lifetime: AbortSignal) {
    const api = manager();
    if (!api?.registerTool) return false;
    lifetime.throwIfAborted();
    const catalogues = await Promise.allSettled(
      [...clients.values()].map((client) => client.discover(lifetime)),
    );
    lifetime.throwIfAborted();
    const available = new Map<string, Definition[]>();
    for (const result of catalogues) {
      if (result.status === 'fulfilled')
        for (const tool of result.value) {
          const versions = available.get(tool.name) ?? [];
          versions.push(tool);
          available.set(tool.name, versions);
        }
    }
    if (!available.size)
      throw new ReadError('Public Pod catalogue unavailable.', {
        cause: catalogues.find((result) => result.status === 'rejected')
          ?.reason,
      });

    const registration = new AbortController();
    const registered = AbortSignal.any([lifetime, registration.signal]);
    const current = () => currentView(page.view?.(), sources);
    const definitions = [...available.values()].map(pageRead);
    definitions.push(
      define(
        'describe_view',
        'Start here for the current page, selected resource and available public sources. Reads cover the whole public graph, including records outside this view.',
      ),
      define(
        'list_pods',
        'List only the public Pod base URLs offered by this page. Use these as targets.',
      ),
    );
    if (hasProfileTool) definitions.push(profileTool);
    if (page.show)
      definitions.push(
        define(
          'show_resource',
          'Show an eligible record in this tab only when requested. Use the exact resource IRI and its Pod.',
          {
            target: { ...iri, description: 'One Pod base URL from list_pods.' },
            resource_iri: iri,
          },
          pods.length > 1 ? ['target', 'resource_iri'] : ['resource_iri'],
        ),
      );

    function bind(definition: Definition) {
      const { name, description, inputSchema } = definition;
      const usesView =
        name === 'describe_view' ||
        name === 'describe_pod' ||
        name === 'show_resource';
      const annotations = {
        readOnlyHint: name !== 'show_resource',
        untrustedContentHint: true,
      } as const;
      const tool: Tool = {
        ...definition,
        annotations,
        async execute(args = {}, options) {
          const call = options?.signal
            ? AbortSignal.any([registered, options.signal])
            : registered;
          call.throwIfAborted();
          const screen = usesView ? page.viewSignal?.() : undefined;
          const signal = screen ? AbortSignal.any([call, screen]) : call;
          signal.throwIfAborted();
          let selected: string[] = [];
          let failed_pods: string[] = [];
          let profileCall: ProfileCall | undefined;
          let ok = false;
          try {
            validate(inputSchema, args);
            if (name === 'describe_view') {
              const view = await describeView(
                current(),
                hasProfileTool,
                signal,
              );
              signal.throwIfAborted();
              ok = true;
              return {
                ...view,
                timeZone: config.timeZone,
                ...(pods.length === 1
                  ? { source: publicSources[0] }
                  : { sources: publicSources }),
              };
            }
            if (name === 'list_pods') {
              ok = true;
              return { pods: publicSources };
            }
            if (name === 'show_resource') {
              const pod = (args.target ?? pods[0]) as string;
              if (!clients.has(pod)) throw new ReadError('Unknown Pod.');
              selected = [pod];
              const resource_iri = args.resource_iri as string;
              const shown = await page.show!({ pod, resource_iri }, signal);
              // An accepted navigation can itself replace the screen synchronously.
              (shown ? call : signal).throwIfAborted();
              ok = shown;
              return ok
                ? { opening: resource_iri }
                : { error: 'This page cannot display that resource.' };
            }

            const { targets: requested, ...input } = args;
            const active = name === 'describe_pod' ? current() : undefined;
            const filtered = input.shape_iri || input.predicate_iri;
            const contexts = input.context_iri as string[] | undefined;
            // An explicit choice of other contexts bypasses the selected app's interpretation.
            const sameContexts =
              !contexts ||
              contexts.every((context) =>
                active?.bindings.some((binding) => binding.context === context),
              );
            const focused =
              active && sameContexts && !filtered && !input.overview
                ? active.source
                : undefined;
            const defaults = focused ? [focused.pod] : pods;
            selected =
              requested === undefined
                ? defaults
                : [...new Set(requested as string[])];
            if (active) {
              if (input.overview && filtered)
                throw new ReadError('Choose an overview or a detail filter.');
              profileCall = filtered ? 'filtered' : 'overview';
              if (focused && active.shape && selected.includes(focused.pod))
                profileCall = Object.keys(args).length ? 'current' : 'default';
            }
            const results = await Promise.all(
              selected.map(async (pod) => {
                const client = clients.get(pod);
                if (!client)
                  return {
                    pod,
                    ok: false,
                    error: { kind: 'not_connected', message: 'Unknown Pod.' },
                  };
                try {
                  if (!active)
                    return {
                      pod,
                      ok: true,
                      result: await client.read(name, input, signal),
                    };
                  const local = pod === focused?.pod;
                  const bindings = bindingsFor(
                    local ? active.bindings : client.profiles,
                    contexts,
                  );
                  const filter =
                    local && active.shape
                      ? { ...input, shape_iri: active.shape }
                      : input;
                  const result = await describeBindings(
                    bindings,
                    filter,
                    active.language,
                    signal,
                  );
                  return { pod, ok: true, result };
                } catch (error) {
                  signal.throwIfAborted();
                  const message =
                    error instanceof ReadError
                      ? error.message
                      : 'Public resource unavailable.';
                  return {
                    pod,
                    ok: false,
                    error: {
                      kind:
                        error instanceof ToolError ? 'tool_error' : 'pod_error',
                      message,
                    },
                  };
                }
              }),
            );
            signal.throwIfAborted();
            failed_pods = results.filter((r) => !r.ok).map((r) => r.pod);
            ok = !failed_pods.length;
            return ok
              ? { pods: results }
              : { pods: results, partial: true, failed_pods };
          } catch (error) {
            signal.throwIfAborted();
            return {
              error:
                error instanceof ReadError
                  ? error.message
                  : 'Public resource unavailable.',
            };
          } finally {
            page.onCall?.(name, [...selected], ok, failed_pods, profileCall);
          }
        },
      };
      // Opera accepts the flat definition. The ToolManager draft groups agent metadata.
      return {
        ...tool,
        naturalLanguageProperties: {
          description,
          inputSchema,
          annotations,
          outputSchema: { type: 'object' },
        },
      };
    }

    try {
      await Promise.all(
        definitions.map(async (def) =>
          api.registerTool(bind(def), { signal: registered }),
        ),
      );
      registered.throwIfAborted();
      return true;
    } catch (error) {
      registration.abort();
      throw error;
    }
  }

  return {
    register,
    /** Match a host selection against the explicit declarations before
     * discovery. Only a sole Pod can be implicit. Contexts and profiles
     * supplied by a bound view must have a matching public binding. */
    hasSource(pod?: string, context?: string, profile?: string) {
      try {
        const source =
          pod === undefined
            ? sources.length === 1
              ? sources[0]
              : undefined
            : clients.get(podBase(pod));
        if (!source) return false;
        if (context === undefined && profile === undefined) return true;
        return (
          bindingsFor(
            source.profiles,
            context === undefined ? undefined : [context],
            profile,
          ).length > 0
        );
      } catch {
        return false;
      }
    },
    async getResource({ pod, resource_iri }: Selection, signal: AbortSignal) {
      const client = clients.get(podBase(pod));
      if (!client) throw new ReadError('Unknown Pod.');
      return client.read('get_resource', { resource_iri }, signal);
    },
  };
}

/** Install once for a plain page. After ready resolves false, error exposes a
 * setup failure to the host only. It stays undefined when WebMCP is absent or
 * the host disposed during setup. Dispose to abort requests and release tools. */
export function installWebMcp(options: WebMcpConfig & WebMcpPage) {
  const client = createWebMcp(options);
  const scope = new AbortController();
  const dispose = () => scope.abort();
  if (typeof window !== 'undefined')
    window.addEventListener(
      'pagehide',
      (event) => {
        if (!event.persisted) dispose();
      },
      { signal: scope.signal },
    );
  let error: Error | undefined;
  const ready = client
    .register(options, scope.signal)
    .catch((cause: unknown) => {
      if (!scope.signal.aborted)
        error =
          cause instanceof Error
            ? cause
            : new Error('WebMCP registration failed.', { cause });
      return false;
    });
  return {
    ready,
    get error() {
      return error;
    },
    dispose,
    getResource: client.getResource,
  };
}
