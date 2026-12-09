import { useEffect, useId, useRef, useState } from 'react';
import type { BoundPod, LoadState, PodRead } from '@sempods/app-sdk';
import {
  LoadNotice,
  useMessages,
  usePodLoad,
  useSdkLocale,
} from '@sempods/app-sdk/react';
import {
  appendStep,
  MAX_DEPTH,
  PAGE_SIZE,
  readFeed,
  type FeedItem,
  type FeedStep,
  type Link,
} from './feed.js';
import { refreshable, useOnReturn } from './foreground-refresh.js';
import { readableDate, readableName } from './rdf-values.js';

export interface FeedOptions {
  /** The reader's languages, preferred first. An inline array is fine. */
  readonly languages: readonly string[];
  /** The app's publication cutoff; see `FeedRequest.before`. */
  readonly before?: string | undefined;
  /**
   * Items the first read of a handle reads, such as the depth the reader
   * left when they opened an item; `PAGE_SIZE` by default, at most
   * `MAX_DEPTH`.
   */
  readonly depth?: number;
  /** For what the person looks at now. */
  readonly priority?: 'current';
}

export interface FeedData extends FeedStep {
  /** The handle, grants and request the items were read with. */
  readonly stamp: string;
  /** Items the last step added after the ones shown; undefined after a read from the top. */
  readonly appended?: number;
}

export interface Feed {
  /** The one loader of the whole feed: every page and both reads of each. */
  readonly state: LoadState<FeedData>;
  /** What to show: ready items, or the kept ones while reading or after a failure. */
  readonly items: readonly FeedItem[];
  /** There is a next page. */
  readonly hasMore: boolean;
  /**
   * What the person last asked for: a next page, or a read from the top. A
   * read the loader starts itself, such as after changed grants, always
   * reads from the top and shows no items until it answers.
   */
  readonly step: 'more' | 'top';
  /** Reads the next page after the items shown. */
  more(): void;
  /** Repeats the failed step: the same next page, or the read from the top. */
  retry(): void;
  /** Reads from the top to the depth shown, at most `MAX_DEPTH` items. */
  refresh(): void;
  /** Stops the read and withdraws the items, as `usePodLoad`'s `cancel`. */
  cancel(): void;
}

/** A next page to read after `after`, for the read the next reload starts. */
interface Plan {
  readonly after: FeedData;
  signal?: AbortSignal;
}

const depthOf = (depth: number) =>
  Math.min(MAX_DEPTH, Math.max(PAGE_SIZE, Math.trunc(depth) || PAGE_SIZE));

/**
 * A feed of one Pod, page by page, through one `usePodLoad`. The items stay
 * shown while the next page loads and after it failed. Lost read access, a
 * sign-out or `cancel` withdraws all of them; a new handle starts at
 * `depth`. Changed grants, returning access and a changed request
 * (languages, cutoff) read from the top to the depth the reader had: no list
 * ever combines reads under two grants. Besides that depth, a number, the
 * hook holds the shown pages only while their next page is read.
 */
export function useFeed(pod: BoundPod | null, options: FeedOptions): Feed {
  const { languages, before, priority } = options;
  const request = JSON.stringify([languages, before ?? null]);
  const initial = depthOf(options.depth ?? PAGE_SIZE);
  /** The items the reader asked for, and the handle they asked it of. */
  const depth = useRef<{
    readonly pod?: string | undefined;
    readonly items: number;
  }>({
    items: initial,
  });
  const plan = useRef<Plan | undefined>(undefined);
  const [step, setStep] = useState<'more' | 'top'>('top');
  const read: PodRead<FeedData> = async (handle, signal) => {
    const stamp = JSON.stringify([
      handle.key,
      handle.getSnapshot().revision,
      request,
    ]);
    // A plan belongs to the read it starts and its transient repeats. Any
    // other read, such as a restart for changed grants, starts at the top.
    let planned = plan.current;
    if (planned && !planned.signal) {
      planned.signal = signal;
      signal.addEventListener('abort', () => {
        if (plan.current === planned) plan.current = undefined;
      });
    }
    if (planned?.signal !== signal) planned = undefined;
    // Shown items under other grants or another request are never continued.
    const after = planned?.after.stamp === stamp ? planned.after : undefined;
    // Every handle starts at `depth`, also one the reader comes back to.
    if (depth.current.pod !== handle.key)
      depth.current = { pod: handle.key, items: initial };
    const result = await readFeed(
      handle,
      {
        languages,
        before,
        after: after?.next,
        count: after?.next ? PAGE_SIZE : depthOf(depth.current.items),
      },
      signal,
    );
    if (plan.current === planned) plan.current = undefined;
    if (result.kind !== 'ok') return result;
    if (!after?.next) return { kind: 'ok', body: { ...result.body, stamp } };
    const body = appendStep(after.items, result.body);
    return {
      kind: 'ok',
      body: {
        ...body,
        stamp,
        appended: body.items.length - after.items.length,
      },
    };
  };
  const feed = usePodLoad(pod, read, {
    key: request,
    retain: true,
    retry: { transient: 1 },
    priority,
  });
  const { state, data, reload, cancel } = feed;
  const start = (after: FeedData | undefined) => {
    const planned: Plan | undefined = after ? { after } : undefined;
    plan.current = planned;
    void reload();
    // Only the read this reload starts at once may use it.
    if (planned && !planned.signal) plan.current = undefined;
  };
  return {
    state,
    items: data?.items ?? [],
    hasMore: data?.next !== undefined,
    step,
    more() {
      if (state.kind === 'loading' || !data?.next) return;
      depth.current = { pod: pod?.key, items: data.items.length + PAGE_SIZE };
      setStep('more');
      start(data);
    },
    retry() {
      if (state.kind === 'loading') return;
      start(step === 'more' && data?.next ? data : undefined);
    },
    refresh() {
      if (state.kind === 'loading') return;
      depth.current = {
        pod: pod?.key,
        items: Math.max(PAGE_SIZE, data?.items.length ?? 0),
      };
      setStep('top');
      start(undefined);
    },
    cancel,
  };
}

const texts = {
  en: {
    feed: 'Articles',
    loadMore: 'Load more',
    retry: 'Retry',
    loadingMore: 'Loading more articles…',
    added: (count: number) =>
      count === 1 ? '1 more article.' : `${count} more articles.`,
    failedMore: 'More articles could not be loaded.',
    end: 'No more articles.',
    empty: 'No articles.',
    untitled: 'Untitled article',
    unnamed: 'unnamed',
    by: 'By',
    in: 'In',
    partial: 'Some details are not shown.',
  },
  de: {
    feed: 'Artikel',
    loadMore: 'Mehr laden',
    retry: 'Erneut versuchen',
    loadingMore: 'Weitere Artikel werden geladen…',
    added: (count: number) =>
      count === 1 ? '1 weiterer Artikel.' : `${count} weitere Artikel.`,
    failedMore: 'Weitere Artikel konnten nicht geladen werden.',
    end: 'Keine weiteren Artikel.',
    empty: 'Keine Artikel.',
    untitled: 'Artikel ohne Titel',
    unnamed: 'ohne Namen',
    by: 'Von',
    in: 'In',
    partial: 'Einige Angaben werden nicht gezeigt.',
  },
};

function Names({ links }: { readonly links: readonly Link[] }) {
  const t = useMessages(texts);
  return links.map((link, index) => (
    <span key={index}>
      {index > 0 && ', '}
      <span lang={link.name?.language}>
        {link.name?.value ?? (link.iri ? readableName(link.iri) : t.unnamed)}
      </span>
    </span>
  ));
}

function Item({
  item,
  id,
  heading,
}: {
  readonly item: FeedItem;
  readonly id: string;
  readonly heading: (element: HTMLElement | null) => void;
}) {
  const t = useMessages(texts);
  const { format } = useSdkLocale();
  const date = item.date?.term;
  return (
    <article aria-labelledby={id}>
      <h3 id={id} ref={heading} tabIndex={-1} lang={item.title?.language}>
        {item.title?.value ?? t.untitled}
      </h3>
      {date && (
        <time dateTime={date.value}>
          {readableDate(date.value, date.datatype, format) ?? date.value}
        </time>
      )}
      {item.authors.length > 0 && (
        <p>
          {t.by} <Names links={item.authors} />
        </p>
      )}
      {item.channels.length > 0 && (
        <p>
          {t.in} <Names links={item.channels} />
        </p>
      )}
      {item.image && (
        <img
          src={item.image.url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      )}
      {item.truncated && <p>{t.partial}</p>}
    </article>
  );
}

/**
 * A placeholder list for `useFeed`: a *Load more* button, a status region
 * that announces loading, added items, the end, an empty feed and a failure, and focus on
 * the first added item when the button still had it. It reads again when the
 * person returns to the page (`useOnReturn`), never after a refusal.
 */
export function FeedList({ feed }: { readonly feed: Feed }) {
  const t = useMessages(texts);
  const id = useId();
  const headings = useRef(new Map<string, HTMLElement>());
  const button = useRef<HTMLButtonElement>(null);
  /** The button asked for the page whose items are not shown yet. */
  const asked = useRef(false);
  const { state, items, step } = feed;
  const ready = state.kind === 'ready' ? state.data : undefined;
  useEffect(() => {
    if (state.kind === 'loading' || !asked.current) return;
    asked.current = false;
    if (ready?.appended === undefined) return;
    // Focus moves from the button, or from where it was at the end of the
    // feed; a reader who moved elsewhere meanwhile stays there.
    const active = document.activeElement;
    if (active !== button.current && active !== document.body) return;
    const first = ready.items[ready.items.length - ready.appended];
    if (first) headings.current.get(first.iri)?.focus();
  }, [state.kind, ready]);
  useOnReturn(() => {
    if (refreshable(state)) feed.refresh();
  });
  // A next page is read or failed only beside the items it continues.
  const failedMore =
    state.kind === 'failed' && step === 'more' && items.length > 0;
  const loading = state.kind === 'loading';
  const status =
    loading && step === 'more' && items.length > 0
      ? t.loadingMore
      : failedMore
        ? t.failedMore
        : ready
          ? items.length === 0
            ? t.empty
            : [
                ready.appended === undefined ? '' : t.added(ready.appended),
                ready.next ? '' : t.end,
              ]
                .join(' ')
                .trim()
          : '';
  return (
    <section aria-label={t.feed}>
      {!failedMore && <LoadNotice state={state} reload={feed.retry} />}
      <ul aria-busy={loading}>
        {items.map((item, index) => (
          <li key={item.iri}>
            <Item
              item={item}
              id={`${id}-${index}`}
              heading={(element) => {
                if (element) headings.current.set(item.iri, element);
                else headings.current.delete(item.iri);
              }}
            />
          </li>
        ))}
      </ul>
      <p role="status">{status}</p>
      {(feed.hasMore || failedMore) && items.length > 0 && (
        <button
          ref={button}
          type="button"
          aria-disabled={loading}
          onClick={() => {
            if (loading) return;
            asked.current = true;
            if (failedMore) feed.retry();
            else feed.more();
          }}
        >
          {failedMore ? t.retry : t.loadMore}
        </button>
      )}
    </section>
  );
}
