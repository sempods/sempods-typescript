import type { ProfileBinding } from './profile.js';
import { bindingsFor } from './profile.js';

/** Only static public metadata belongs here. Anonymous reads cover the whole public graph.
 * A profile's context limits its interpretation, never access to the data. */
export interface PublicPod {
  pod: string;
  profiles?: readonly ProfileBinding[];
  app?: string;
  guidance?: string;
  publication?: string;
  timeZone?: string;
}

/** One source and an exact resource IRI. The host checks both before navigating. */
export interface Selection {
  pod: string;
  resource_iri: string;
}

/** Bind the active resource to a full shape IRI. Omit reading_shape for an overview,
 * or set it to null for an explicitly unprofiled selection. Specify pod on multi-Pod pages.
 * context_iri and profile disambiguate multiple declared interpretations. */
export interface WebMcpView extends Partial<Selection> {
  language?: string;
  url?: string;
  reading_shape?: string | null;
  context_iri?: string;
  profile?: string;
}

export function podBase(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.href.includes('?') ||
    url.href.includes('#')
  )
    throw new TypeError('Expected a public HTTPS Pod base URL.');
  return url.href.replace(/\/+$/, '');
}

export function publicSource(value: string | PublicPod) {
  const source = typeof value === 'string' ? { pod: value } : value;
  const pod = podBase(source.pod);
  const profiles =
    source.profiles?.map(({ context, profile, loadProfile }) => {
      if (!context || !profile || typeof loadProfile !== 'function')
        throw new TypeError('Expected a context and application profile.');
      return { context, profile, loadProfile };
    }) ?? [];
  // Build an explicit public projection. Never spread a host object into an agent response.
  const info = {
    pod,
    access: 'public',
    mcp: pod + '/_system/mcp',
    app: source.app,
    guidance: source.guidance,
    publication: source.publication,
    timeZone: source.timeZone,
    profiles: profiles.map(({ context, profile }) => ({ context, profile })),
  };
  return { pod, profiles, info };
}

export function currentView(
  view: WebMcpView = {},
  sources: readonly ReturnType<typeof publicSource>[],
) {
  const { reading_shape, language, resource_iri, context_iri, profile, url } =
    view;
  const pod =
    view.pod !== undefined
      ? podBase(view.pod)
      : sources.length === 1
        ? sources[0]!.pod
        : undefined;
  const source =
    resource_iri && reading_shape !== undefined
      ? sources.find((s) => s.pod === pod)
      : undefined;
  const bindings =
    source && reading_shape
      ? bindingsFor(
          source.profiles,
          context_iri ? [context_iri] : undefined,
          profile,
        )
      : [];
  return {
    resource_iri,
    language: language || document.documentElement?.lang || 'en',
    url,
    context_iri,
    profile,
    pod,
    source,
    bindings,
    shape: source ? reading_shape : undefined,
  };
}

export async function describeView(
  snapshot: ReturnType<typeof currentView>,
  hasProfileTool: boolean,
  signal: AbortSignal,
) {
  const {
    bindings,
    shape,
    pod,
    resource_iri,
    language,
    url,
    context_iri,
    profile,
  } = snapshot;
  const view = {
    pod,
    resource_iri,
    language,
    url,
    context_iri,
    profile,
    reading_shape: shape,
  };
  if (!shape || bindings.length !== 1) return view;
  const binding = bindings[0]!;
  try {
    const index = await binding.loadProfile(signal);
    if (index.version && index.shapes.some((item) => item.iri === shape)) {
      return {
        ...view,
        context_iri: binding.context,
        profile: binding.profile,
        profile_version: index.version,
        ...(hasProfileTool && {
          field_help:
            'Call describe_pod with no arguments for this view’s field meanings and display rules.',
        }),
      };
    }
  } catch {
    // An optional explanation must never prevent access to the selection itself.
    signal.throwIfAborted();
  }
  return view;
}
