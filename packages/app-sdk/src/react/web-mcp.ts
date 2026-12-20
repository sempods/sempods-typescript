import { useLayoutEffect, useRef } from 'react';
import type { BoundView } from '../runtime/view.js';
import { useCommitted } from './hooks.js';
import { useSdkLocale } from './locale.js';

type ShowResource = (
  selection: { pod: string; resource_iri: string },
  signal: AbortSignal,
) => boolean | Promise<boolean>;

// Only the public projection crosses this boundary. The React entry and its
// declarations must also work in apps that do not install @sempods/web-mcp.
interface PublicView {
  url: string;
  language: string;
  pod?: string;
  resource_iri?: string;
  reading_shape?: string | null;
  context_iri?: string;
  profile?: string;
}

interface PublicReader {
  hasSource(pod?: string, context?: string, profile?: string): boolean;
  register(
    page: {
      view: () => PublicView;
      viewSignal: () => AbortSignal;
      show?: ShowResource;
    },
    lifetime: AbortSignal,
  ): Promise<boolean>;
}

/** One public screen. Never pass private selections, preview URLs or credentials. */
export interface WebMcpViewOptions {
  /** Stable createWebMcp client built from the site's explicit public declaration.
   * Omit for a site without public tools. */
  reader?: PublicReader | undefined;
  /** Set false while loading, inactive or previewing. Defaults to true. */
  enabled?: boolean;
  /** Canonical public page URL, independent of the browser's address bar. */
  url: string;
  /** Defaults to the SDK language. */
  language?: string;
  /** Explicit public Pod URL or a bound view with a declared public context.
   * An archive keeps its explicit Pod. Omit for a single Pod or a cross-Pod
   * archive. A null source waits for a view. */
  source?: string | Pick<BoundView, 'podUrl' | 'contextIri'> | null;
  /** Exact public resource IRI. Omit for the archive. */
  resource?: string | undefined;
  /** A full reading shape IRI or #fragment relative to shapesUrl.
   * A resource without a shape is explicitly unprofiled. */
  shape?: string | null | undefined;
  /** Absolute URL of the published shapes document. */
  shapesUrl?: string;
  /** Select one of several public interpretations of this context. */
  profile?: string;
  /** Offer show_resource only with a host policy. Check eligibility and the
   * signal before navigating, then return whether the record was opened. */
  showResource?: ShowResource;
  /** Optional local diagnostics for setup failures. */
  onError?: (error: unknown) => void;
}

function readingShape(shape?: string | null, base?: string) {
  if (!shape?.startsWith('#')) return shape || null;
  return base && URL.canParse(shape, base) ? new URL(shape, base).href : null;
}

/** Register once for a public reader and expose only committed screens.
 * The host owns routes and publication rules. No provider or session is required. */
export function useWebMcpView({
  reader,
  enabled = true,
  source,
  resource,
  url,
  shape,
  shapesUrl,
  profile,
  language,
  showResource,
  onError,
}: WebMcpViewOptions): void {
  const locale = useSdkLocale();
  const lang = language ?? locale.language;
  const pod = typeof source === 'string' ? source : source?.podUrl;
  const context = typeof source === 'string' ? undefined : source?.contextIri;
  const archive = !resource && source === undefined;
  const active =
    enabled &&
    source !== null &&
    (archive || reader?.hasSource(pod, context, profile))
      ? reader
      : undefined;
  const canShow = !!showResource;
  const callbacks = useCommitted({ showResource, onError });
  const screen = useRef<{ view: PublicView; signal: AbortSignal } | null>(null);

  useLayoutEffect(() => {
    if (!active) return;
    const lifetime = new AbortController();
    const view: PublicView = { language: lang, url };
    if (pod) view.pod = pod;
    if (resource) {
      view.resource_iri = resource;
      view.reading_shape = readingShape(shape, shapesUrl);
      if (context) view.context_iri = context;
      if (profile) view.profile = profile;
    }
    screen.current = { view, signal: lifetime.signal };
    return () => lifetime.abort();
  }, [active, lang, url, resource, shape, shapesUrl, pod, context, profile]);

  useLayoutEffect(() => {
    if (!active) return;
    const lifetime = new AbortController();
    // Let Strict Mode's first cleanup (or an immediate preview) win before discovery.
    queueMicrotask(async () => {
      if (lifetime.signal.aborted) return;
      const show: ShowResource = (selection, signal) =>
        callbacks.current.showResource?.(selection, signal) ?? false;
      try {
        await active.register(
          {
            view: () => screen.current!.view,
            viewSignal: () => screen.current!.signal,
            ...(canShow && { show }),
          },
          lifetime.signal,
        );
      } catch (error) {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        callbacks.current.onError?.(error);
      }
    });
    return () => lifetime.abort();
  }, [active, canShow, callbacks]);
}
