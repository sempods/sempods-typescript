import { define, iri, targets, ReadError, type Args } from './schema.js';

type Labels = Readonly<Record<string, string>>;
type Described = { name: Labels; description: Labels };

/** The versioned projection of an app's active read shapes. All IRIs are absolute.
 * Keys in name and description are language tags, with '' for untagged text. */
export interface ReadingProfile {
  url: string;
  version: string;
  shapes: readonly (Described & {
    iri: string;
    types: readonly string[];
    fields: readonly (Described & { path: string; node?: string })[];
  })[];
}

/** One host-declared interpretation of data in a public context.
 * Only the host chooses what to load. No agent-supplied IRI is dereferenced. */
export interface ProfileBinding {
  context: string;
  profile: string;
  /** May run on each view or profile lookup. The host controls caching and
   * version changes. Failed or cancelled loads should remain retryable. */
  loadProfile: (signal: AbortSignal) => Promise<ReadingProfile>;
}

/** Omit both detail filters for an overview. Supply a full IRI to get field meanings. */
export interface ProfileFilter {
  shape_iri?: string;
  predicate_iri?: string;
}

export const profileTool = define(
  'describe_pod',
  'Call with no arguments for the app’s field meanings, roles, links and display rules for the current reading_shape. Without an active shape, returns an overview or reports a missing profile. Use get_resource for actual data.',
  {
    targets: {
      ...targets,
      description:
        'Optional Pod URLs. With no arguments use the current view, if bound. [] selects none.',
    },
    overview: {
      type: 'boolean',
      description:
        'List available shapes and field paths instead of explaining the current shape.',
    },
    context_iri: { type: 'array', minItems: 1, items: iri },
    predicate_iri: {
      ...iri,
      description: 'Optional absolute property IRI, all matching shapes.',
    },
    shape_iri: {
      ...iri,
      description: 'Optional full shape IRI, including the fragment.',
    },
  },
);

/** Interpret a prepared profile without browser globals or network calls.
 * Results preserve separate meanings for the same path on different shapes.
 * Language preference is exact tag, base language, untagged, English, first available. */
export function describeReadingProfile(
  index: ReadingProfile,
  filter: ProfileFilter = {},
  language = 'en',
) {
  if (!index.version || !index.url)
    throw new TypeError('Expected a versioned reading profile.');
  const compact = (value: string) =>
    value.startsWith(index.url + '#')
      ? value.slice(index.url.length)
      : value.replace(/^https:\/\/schema\.org\//, 'schema:');
  const used = new Set<string>();
  function localized(values: Labels) {
    for (const key of [
      language,
      language.split('-')[0]!,
      '',
      'en',
      ...Object.keys(values),
    ]) {
      if (Object.hasOwn(values, key) && values[key]) {
        used.add(key);
        return values[key];
      }
    }
    return undefined;
  }
  function explain(item: Described) {
    return { name: localized(item.name), meaning: localized(item.description) };
  }
  const overview = !filter.predicate_iri && !filter.shape_iri;
  const shapes = index.shapes.flatMap((shape) => {
    if (filter.shape_iri && shape.iri !== filter.shape_iri) return [];
    const fields = shape.fields.filter(
      (f) => !filter.predicate_iri || f.path === filter.predicate_iri,
    );
    if (!fields.length && filter.predicate_iri) return [];
    return [
      {
        shape: compact(shape.iri),
        classes: shape.types.map(compact),
        ...(overview ? { name: localized(shape.name) } : explain(shape)),
        fields: overview
          ? fields.map((f) => compact(f.path))
          : fields.map((f) => ({
              path: compact(f.path),
              ...explain(f),
              ...(f.node ? { next_shape: compact(f.node) } : {}),
            })),
      },
    ];
  });
  return {
    version: index.version,
    source: index.url,
    role: 'read',
    languages: [...used],
    note:
      'App interpretation. # is relative to source, schema: is https://schema.org/. ' +
      (overview
        ? 'For exact meanings request the full shape_iri or predicate_iri.'
        : 'Each field describes its own path. Check actual values separately. These descriptions do not establish validation, permissions or owner endorsement.'),
    shapes,
  };
}

// Never fall back to another context's rules for the selected resource.
export function bindingsFor(
  bindings: readonly ProfileBinding[],
  contexts?: readonly string[],
  profile?: string,
) {
  return bindings.filter(
    (b) =>
      (!contexts || contexts.includes(b.context)) &&
      (!profile || profile === b.profile),
  );
}

export async function describeBindings(
  bindings: readonly ProfileBinding[],
  input: Args,
  language: string,
  signal: AbortSignal,
) {
  const filter: ProfileFilter = {};
  if (typeof input.predicate_iri === 'string')
    filter.predicate_iri = input.predicate_iri;
  if (typeof input.shape_iri === 'string') filter.shape_iri = input.shape_iri;
  if (!bindings.length)
    return {
      profile: null,
      note: 'No reading profile bound here. Inspect actual resources with get_resource or sparql_select. Do not infer rules from examples.',
    };
  const profiles = await Promise.all(
    bindings.map(async (b) => {
      const origin = { context_iri: b.context, profile: b.profile };
      try {
        const index = await b.loadProfile(signal);
        signal.throwIfAborted();
        return {
          ...origin,
          ...describeReadingProfile(index, filter, language),
        };
      } catch {
        signal.throwIfAborted();
        return { ...origin, error: 'Reading profile unavailable.' };
      }
    }),
  );
  if (profiles.every((p) => 'error' in p))
    throw new ReadError('Reading profile unavailable.');
  if (profiles.length === 1) return profiles[0]!;
  return {
    profiles,
    partial: profiles.some((p) => 'error' in p),
    note: 'Multiple app interpretations. Keep their sources distinct. Ask which profile applies if the guidance differs.',
  };
}
